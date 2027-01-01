import { features } from "./features";
import { createHash } from "node:crypto";
import type { CalendarDate } from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { booksEnabled } from "./company-features";
import { calendarVisible, deadlinePath } from "./calendar-visibility";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import {
  maskedDestination,
  sealChatDestination,
  sendChat,
  type ChatFetch,
  type ChatService,
} from "./chat-transport";

export const CHAT_CATEGORIES = ["approval", "deadline", "deposit", "failure"] as const;
type Category = (typeof CHAT_CATEGORIES)[number];
type Kind = Exclude<Category, "deadline"> | "today" | "overdue";

const day = 24 * 60 * 60 * 1000;
const pending = { status: "pending" };
const cleared = {
  candidate: null,
  candidateCategories: [],
  candidateAttempts: 0,
  candidateNextAt: null,
};
const MAX_ATTEMPTS = 5;

/** 5, 10, 20 and 40 minutes after the failed attempt. */
function nextAttempt(from: Date, attempts: number) {
  return new Date(from.getTime() + 300_000 * 2 ** (attempts - 1));
}

function categories(value: unknown) {
  return CHAT_CATEGORIES.filter((key) => Array.isArray(value) && value.includes(key));
}

async function company(db: Db) {
  return db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, chatNotificationsEnabled: true, chatSettings: true },
  });
}

export async function getChatSettings(db: Db) {
  const row = await company(db);
  const settings = row?.chatSettings;
  const destination = settings?.destination
    ? maskedDestination(settings.companyId, settings.destination)
    : null;
  return {
    enabled: row?.chatNotificationsEnabled ?? false,
    destination,
    categories: settings?.candidate
      ? categories(settings.candidateCategories)
      : settings?.destination
        ? categories(settings.categories)
        : [...CHAT_CATEGORIES],
    stopped: Boolean(settings?.stoppedAt || (settings?.destination && !destination)),
    testResult: settings?.candidateAttempts ? "retrying" : settings?.testResult,
    lastSentAt: settings?.lastSentAt ?? null,
  };
}

async function changed(tx: Tx, companyId: string, actor: string) {
  await appendAuditLog(tx, {
    actor,
    entity: "company",
    entityId: companyId,
    action: "company.chat",
  });
}

export function requestChatTest(db: Db, form: FormData, actor: string) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "chat");
    const row = await company(tx);
    if (!row?.chatNotificationsEnabled)
      throw new SettingsError("チャットへの通知をオンにしてください");
    const candidateCategories = categories(form.getAll("category"));
    if (!candidateCategories.length) throw new SettingsError("通知の種類を選んでください");
    const candidate = sealChatDestination(row.id, form, row.chatSettings?.destination);
    const data = { ...cleared, candidate, candidateCategories, testResult: "pending" };
    await tx.chatSettings.upsert({
      where: { companyId: row.id },
      create: { companyId: row.id, ...data },
      update: data,
    });
    await changed(tx, row.id, actor);
  });
}

export async function cancelChatQueue(tx: Tx, companyId: string) {
  await lockSettings(tx, "chat");
  await tx.chatSettings.updateMany({
    where: { companyId },
    data: { ...cleared, testResult: null },
  });
  await tx.chatEvent.updateMany({ where: { companyId, ...pending }, data: { status: "skipped" } });
}

export function stopChatNotifications(db: Db, actor: string) {
  return runInTransaction(db, async (tx) => {
    const row = await company(tx);
    if (!row) return;
    await cancelChatQueue(tx, row.id);
    await tx.chatSettings.updateMany({
      where: { companyId: row.id },
      data: { destination: null, categories: [], stoppedAt: null },
    });
    await changed(tx, row.id, actor);
  });
}

async function active(db: Db, category: Category) {
  const settings = await db.chatSettings.findFirst({
    where: { company: { chatNotificationsEnabled: true }, destination: { not: null } },
    select: { companyId: true, categories: true, deadlineDay: true },
  });
  if (settings && categories(settings.categories).includes(category)) {
    return settings;
  }
  return undefined;
}

function eventKey(kind: Kind, source: string) {
  return createHash("sha256")
    .update(JSON.stringify([kind, source]))
    .digest("hex");
}

/**
 * Queues an event with the caller's write. A failure here is undone alone: a chat problem never
 * rolls back a payment, an application or a sync.
 */
export function queueChatEvent(db: Db, kind: Exclude<Category, "deadline">, source: string) {
  return runInTransaction(db, async (tx) => {
    await tx.$executeRaw`SAVEPOINT chat_event`;
    try {
      // Turning the feature off updates this row first. The insert is a statement of its own so
      // that, after waiting for it, it reads the switch as it is now.
      const [settings] = await tx.$queryRaw<{ id: string }[]>`
        SELECT company_id AS id FROM chat_settings
        WHERE destination IS NOT NULL AND categories ? ${kind}
        FOR SHARE`;
      if (settings) {
        await tx.$executeRaw`
          INSERT INTO chat_event (key, company_id, kind)
          SELECT ${eventKey(kind, source)}, id, ${kind} FROM company
          WHERE id = ${settings.id} AND chat_notifications_enabled
          ON CONFLICT (key) DO NOTHING`;
      }
    } catch (error) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT chat_event`;
      const reason = error instanceof Error ? error.name : "unknown";
      console.error(`[niho-finance] A chat notification (${kind}) was not queued: ${reason}`);
    }
    await tx.$executeRaw`RELEASE SAVEPOINT chat_event`;
  });
}

/** For a `catch` block: keeps the original error when the failure cannot be queued either. */
export async function queueChatFailure(db: Db, source: string) {
  await queueChatEvent(db, "failure", source).catch(() => undefined);
}

function deadlineEvent(today: CalendarDate, item: { id: string; dueDate: Date }) {
  const kind = item.dueDate < toDbDate(today) ? "overdue" : "today";
  return { kind, key: eventKey(kind, today + ":" + item.id) };
}

export function queueChatDeadlines(db: Db, today: CalendarDate) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "chat");
    const settings = await active(tx, "deadline");
    const date = toDbDate(today);
    if (!settings || (settings.deadlineDay && settings.deadlineDay >= date)) return;
    const { companyId } = settings;
    const claimed = await tx.chatSettings.updateMany({
      where: { companyId, OR: [{ deadlineDay: null }, { deadlineDay: { lt: date } }] },
      data: { deadlineDay: date },
    });
    if (!claimed.count) return;
    const items = await tx.calendarItem.findMany({
      where: { AND: [await calendarVisible(tx), { completedAt: null, dueDate: { lte: date } }] },
      select: { id: true, dueDate: true },
    });
    await tx.chatEvent.createMany({
      data: items.map((item) => ({ companyId, ...deadlineEvent(today, item) })),
      skipDuplicates: true,
    });
  });
}

async function reserve(tx: Tx, service: ChatService, scope: string) {
  if (service !== "google" && service !== "chatwork") return true;
  const now = new Date();
  const since = (ms: number) => ({ gt: new Date(now.getTime() - ms) });
  await tx.chatAttempt.deleteMany({
    where: { sentAt: { lte: new Date(now.getTime() - 300_000) } },
  });
  const recent = await tx.chatAttempt.count({
    where: { scope, sentAt: since(service === "google" ? 1000 : 10_000) },
  });
  if (recent >= (service === "google" ? 1 : 10)) return false;
  if (
    service === "chatwork" &&
    (await tx.chatAttempt.count({
      where: { scope: { startsWith: "chatwork:" }, sentAt: since(300_000) },
    })) >= 300
  ) {
    return false;
  }
  await tx.chatAttempt.create({ data: { id: newId(), scope, sentAt: now } });
  return true;
}

function message(kind: Category, count: number, overdue: number, books: boolean) {
  switch (kind) {
    case "approval":
      return { subject: `承認待ちの申請が ${count} 件あります`, path: "/actions" };
    case "deadline":
      return {
        subject: `期限当日 ${count - overdue} 件・期限超過 ${overdue} 件`,
        path: deadlinePath(books),
      };
    case "deposit":
      return {
        subject: `入金が ${count} 件あります`,
        path: features.some((feature) => feature.keys?.includes("invoicing"))
          ? "/sales"
          : "/actions",
      };
    case "failure":
      return { subject: `処理の失敗が ${count} 件あります`, path: "/actions" };
  }
}

async function activate(
  tx: Tx,
  companyId: string,
  candidate: string,
  selected: Category[],
  now: Date,
) {
  const kinds = selected.flatMap((kind) => (kind === "deadline" ? ["today", "overdue"] : [kind]));
  const where = { companyId, ...pending };
  await tx.chatSettings.update({
    where: { companyId },
    data: {
      ...cleared,
      destination: candidate,
      categories: selected,
      testResult: "sent",
      stoppedAt: null,
      lastSentAt: now,
    },
  });
  await tx.chatEvent.updateMany({
    where: {
      ...where,
      OR: [{ kind: { notIn: kinds } }, { createdAt: { lt: new Date(now.getTime() - day) } }],
    },
    data: { status: "skipped" },
  });
  await tx.chatEvent.updateMany({ where, data: { attempts: 0, nextAttemptAt: now } });
  await changed(tx, companyId, "system");
}

async function deliver(tx: Tx, appUrl: string, fetcher: ChatFetch, kind?: Category) {
  const row = await company(tx);
  const settings = row?.chatSettings;
  if (!row?.chatNotificationsEnabled || !settings) return;
  const { companyId, destination, candidate } = settings;
  const send = (sealed: string, subject: string, path: string) =>
    sendChat(
      companyId,
      sealed,
      subject,
      new URL(path, appUrl).href,
      (service, scope) => reserve(tx, service, scope),
      fetcher,
    );
  if (!kind) {
    if (!candidate || (settings.candidateNextAt && settings.candidateNextAt > new Date())) return;
    const result = await send(candidate, "チャットへの通知の確認", "/settings/chat");
    if (result === "limited") return;
    const candidateAttempts = settings.candidateAttempts + 1;
    if (result === "retry" && candidateAttempts < MAX_ATTEMPTS) {
      const candidateNextAt = nextAttempt(new Date(), candidateAttempts);
      await tx.chatSettings.update({
        where: { companyId },
        data: { candidateAttempts, candidateNextAt },
      });
    } else if (result === "sent") {
      await activate(
        tx,
        companyId,
        candidate,
        categories(settings.candidateCategories),
        new Date(),
      );
    } else {
      await tx.chatSettings.update({
        where: { companyId },
        data: { ...cleared, testResult: "failed" },
      });
      await changed(tx, companyId, "system");
    }
    return;
  }
  if (!destination || settings.stoppedAt || !categories(settings.categories).includes(kind)) return;
  const books = kind !== "deadline" || (await booksEnabled(tx));
  const kinds = kind === "deadline" ? ["today", "overdue"] : [kind];
  let pendingRows = await tx.chatEvent.findMany({
    where: { companyId, ...pending, kind: { in: kinds } },
    select: { key: true, attempts: true, kind: true, nextAttemptAt: true, createdAt: true },
  });
  if (!books && pendingRows.length && settings.deadlineDay) {
    // The company may have switched since the deadline snapshot was queued.
    const days = new Set([
      fromDbDate(settings.deadlineDay),
      ...pendingRows.map((row) => todayInJapan(row.createdAt)),
    ]);
    const items = await tx.calendarItem.findMany({
      where: { AND: [await calendarVisible(tx), { dueDate: { lte: settings.deadlineDay } }] },
      select: { id: true, dueDate: true },
    });
    const visible = new Set<string>();
    for (const day of days) for (const item of items) visible.add(deadlineEvent(day, item).key);
    const skipped = pendingRows.filter((row) => !visible.has(row.key));
    if (skipped.length)
      await tx.chatEvent.updateMany({
        where: { key: { in: skipped.map((row) => row.key) } },
        data: { status: "skipped" },
      });
    pendingRows = pendingRows.filter((row) => visible.has(row.key));
  }
  const now = new Date();
  // A new event must not inherit an earlier batch’s retry limit.
  const retries = pendingRows.filter((item) => item.attempts > 0);
  const rows = retries.length ? retries : pendingRows;
  if (!rows.length || rows.some((item) => item.nextAttemptAt > now)) return;
  const { subject, path } = message(
    kind,
    rows.length,
    rows.filter((item) => item.kind === "overdue").length,
    books,
  );
  const result = await send(destination, subject, path);
  if (result === "limited") return;
  const at = new Date();
  if (result === "stop") {
    await tx.chatSettings.update({ where: { companyId }, data: { stoppedAt: at } });
    await changed(tx, companyId, "system");
    return;
  }
  const attempts = rows.reduce((max, item) => Math.max(max, item.attempts), 0) + 1;
  const retry = result === "retry" && attempts < MAX_ATTEMPTS;
  await tx.chatEvent.updateMany({
    where: { key: { in: rows.map((item) => item.key) } },
    data: {
      attempts,
      status: retry ? "pending" : result === "sent" ? "sent" : "failed",
      nextAttemptAt: nextAttempt(at, attempts),
    },
  });
  if (result === "sent")
    await tx.chatSettings.update({ where: { companyId }, data: { lastSentAt: at } });
  await changed(tx, companyId, "system");
}

export async function deliverChatNotifications(db: Db, appUrl: string, fetcher: ChatFetch) {
  if (
    !(await db.chatSettings.findFirst({
      where: { company: { chatNotificationsEnabled: true } },
      select: { companyId: true },
    }))
  )
    return;
  for (const kind of [undefined, ...CHAT_CATEGORIES]) {
    await runInTransaction(db, async (tx) => {
      await lockSettings(tx, "chat");
      await deliver(tx, appUrl, fetcher, kind);
    });
  }
}
