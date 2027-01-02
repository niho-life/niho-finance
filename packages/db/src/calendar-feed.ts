import { createHash, randomBytes } from "node:crypto";
import {
  addDays,
  addMonthsClamped,
  DEFAULT_BRAND_NAME,
  type CalendarDate,
} from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { CALENDAR_SOURCES, type CalendarSource } from "./calendar-rules";
import { enabledFeatures, featureColumns } from "./company-features";
import { toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { features } from "./features";
import { serializeCalendar } from "./ics";
import { runInTransaction } from "./transaction";

type User = { id: string; payrollOnly?: boolean };

type Input = { sources: CalendarSource[]; withNames: boolean };

const selection = { sources: true, withNames: true, lastReadAt: true, createdAt: true } as const;

function hash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

async function access(db: Db, id: string, today: CalendarDate) {
  const [company, user] = await Promise.all([
    db.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { ...featureColumns, name: true, brandName: true },
    }),
    db.user.findFirst({
      where: {
        id,
        isActive: true,
        role: { not: "viewer" },
        OR: [
          { employee: null },
          {
            employee: {
              isActive: true,
              OR: [{ leftOn: null }, { leftOn: { gte: toDbDate(today) } }],
            },
          },
        ],
      },
      select: {
        id: true,
        email: true,
        role: true,
        customerAccess: true,
        payrollAccess: true,
        employeeId: true,
        employee: { select: { kind: true, hiredOn: true } },
      },
    }),
  ]);
  if (!company || !user) return null;
  const enabled = enabledFeatures(company);
  if (!enabled.calendar) return null;
  // Books, payroll and expenses share the same deadline query.
  const declarations = new Map(
    features.filter((feature) => feature.calendar).map((feature) => [feature.calendar, feature]),
  );
  const providers = await Promise.all(
    [...declarations.values()].map(async (feature) => ({
      feature,
      sources: (await feature.calendarSources?.(db, user, enabled, today)) ?? [],
    })),
  );
  const available = CALENDAR_SOURCES.filter((source) =>
    providers.some((p) => p.sources.includes(source)),
  );
  return { company, user, providers, available };
}

export async function getCalendarFeed(db: Db, user: User) {
  const current = user.payrollOnly ? null : await access(db, user.id, todayInJapan());
  if (!current) return { available: [], feed: null };
  const feed = await db.calendarFeed.findUnique({
    where: { userId: user.id, revokedAt: null },
    select: selection,
  });
  return {
    available: current.available,
    feed: feed && {
      ...feed,
      sources: current.available.filter((source) => feed.sources.includes(source)),
    },
  };
}

async function save(db: Db, user: User, input: Input, token?: string) {
  await runInTransaction(db, async (tx) => {
    const current = user.payrollOnly ? null : await access(tx, user.id, todayInJapan());
    if (!current) throw new SettingsError("カレンダー連携を利用できません");
    if (!Array.isArray(input.sources)) throw new SettingsError("載せる物を選び直してください");
    const sources = current.available.filter((source) => input.sources.includes(source));
    if (
      !sources.length ||
      sources.length !== input.sources.length ||
      typeof input.withNames !== "boolean"
    )
      throw new SettingsError("載せる物を選び直してください");
    const data = { sources, withNames: input.withNames };
    if (token) {
      const issued = {
        ...data,
        tokenHash: hash(token),
        createdAt: new Date(),
        revokedAt: null,
        lastReadAt: null,
      };
      await tx.calendarFeed.upsert({
        where: { userId: user.id },
        create: { ...issued, userId: user.id },
        update: issued,
      });
    } else {
      const result = await tx.calendarFeed.updateMany({
        where: { userId: user.id, revokedAt: null },
        data,
      });
      if (!result.count) throw new SettingsError("購読用 URL を発行してください");
    }
    await appendAuditLog(tx, {
      actor: current.user.email,
      entity: "calendar_feed",
      entityId: user.id,
      action: token ? "calendar_feed.issue" : "calendar_feed.update",
      after: data,
    });
  });
}

export async function issueCalendarFeed(db: Db, user: User, input: Input) {
  const token = randomBytes(32).toString("base64url");
  await save(db, user, input, token);
  return { token };
}

export async function updateCalendarFeed(db: Db, user: User, input: Input) {
  await save(db, user, input);
}

export async function revokeCalendarFeed(db: Db, user: User) {
  await runInTransaction(db, async (tx) => {
    const actor = await tx.user.findUnique({
      where: { id: user.id, isActive: true },
      select: { email: true },
    });
    if (!actor || user.payrollOnly) throw new SettingsError("カレンダー連携を利用できません");
    const revokedAt = new Date();
    const result = await tx.calendarFeed.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt },
    });
    if (result.count)
      await appendAuditLog(tx, {
        actor: actor.email,
        entity: "calendar_feed",
        entityId: user.id,
        action: "calendar_feed.revoke",
        after: { revokedAt },
      });
  });
}

export async function readCalendarFeed(db: Db, token: string, now: Date) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const where = { tokenHash: hash(token), revokedAt: null };
  const feed = await db.calendarFeed.findUnique({
    where,
    select: { ...selection, userId: true, updatedAt: true },
  });
  if (!feed) return null;
  const today = todayInJapan(now);
  const current = await access(db, feed.userId, today);
  if (!current) return null;
  const { company, user, providers } = current;
  const from = addDays(today, -90);
  const to = addMonthsClamped(today, 12);
  const groups = await Promise.all(
    providers.map(async ({ feature, sources }) => {
      const selected = sources.filter((source) => feed.sources.includes(source));
      return selected.length
        ? (feature.calendar?.(db, { user, sources: selected, from, to, today }) ?? [])
        : [];
    }),
  );
  const entries = groups.flat().filter((entry) => entry.startsOn <= to && entry.endsOn >= from);
  const cutoff = new Date(now.getTime() - 600_000);
  if (!feed.lastReadAt || feed.lastReadAt <= cutoff) {
    // Keep the settings timestamp independent of reads, even during a concurrent edit.
    await db.$executeRaw`
      UPDATE calendar_feed SET last_read_at = ${now}
      WHERE token_hash = ${where.tokenHash} AND revoked_at IS NULL
        AND (last_read_at IS NULL OR last_read_at <= ${cutoff})
    `;
  }
  return serializeCalendar({
    name: (company.brandName ?? DEFAULT_BRAND_NAME) + " " + company.name,
    appUrl: process.env.NIHO_FINANCE_APP_URL ?? "http://localhost:3000",
    modifiedAt: feed.updatedAt,
    withNames: feed.withNames,
    entries,
  });
}
