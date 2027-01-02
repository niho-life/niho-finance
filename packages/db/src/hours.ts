// Requires features: hours
import { Prisma } from "./prisma";
import { z } from "zod";
import { dateParts, lastDayOfMonth } from "@niho-finance/ledger";
import { appendAuditLog, appendAuditLogs, type Db, type AuditEntry } from "./audit";
import type { ActorOptions } from "./actor-types";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { isIntegrationActor } from "./integrations";
import { features } from "./features";
import { RevisionConflict, SettingsError } from "./errors";
import { newId } from "./ids";
import { runInTransaction, type Tx } from "./transaction";
import { requiredText, requiredDate, positiveYen } from "./schema-fields";
import {
  canWriteHours,
  canReviewHours,
  canSetHourRate,
  HOURS_ACCESS_MESSAGE,
  resolveUserAccess,
} from "./users";
import { hourDeals } from "./open-deals";
export { hourDeals };
import { labourCost, monthlyLabour, rateForMonth, parseHours } from "./hours-math";
import type { DealLabour } from "./features/types";

export const disabled = "工数をオンにしてください";
const revision = z.number().int().nonnegative();
const id = z.string().min(1).max(64);
const monthField = z.string().transform((m) => requiredDate("対象月").parse(m + "-01"));
export function monthRange(month: string) {
  const from = monthField.parse(month);
  const { year, month: m } = dateParts(from);
  return { from, to: lastDayOfMonth(year, m) };
}
export async function hoursCompany(db: Db) {
  return db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, hoursEnabled: true, customersEnabled: true, hoursClosedThrough: true },
  });
}
export async function hoursAccess(db: Db, options: ActorOptions, review = false) {
  const access = await resolveUserAccess(db, options.actor);
  const user =
    access.state === "registered" ? { ...access.user, payrollOnly: access.payrollOnly } : null;
  if (!user || !(review ? canReviewHours(user) : canWriteHours(user)))
    throw new SettingsError(review ? HOURS_ACCESS_MESSAGE : "工数を記録する権限がありません");
  const company = await hoursCompany(db);
  if (!company?.hoursEnabled || !company.customersEnabled) throw new SettingsError(disabled);
  return { user, company, closed: fromDbDateOrNull(company.hoursClosedThrough) };
}
async function lock(tx: Tx, options: ActorOptions, exclusive: boolean, review = true) {
  if (exclusive) await tx.$queryRaw`SELECT id FROM company ORDER BY created_at LIMIT 1 FOR UPDATE`;
  else await tx.$queryRaw`SELECT id FROM company ORDER BY created_at LIMIT 1 FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM app_user WHERE email=${options.actor.trim().toLowerCase()} FOR SHARE`;
  return hoursAccess(tx, options, review);
}
export async function listHourTargets(db: Db, options: ActorOptions) {
  await hoursAccess(db, options);
  return (await hourDeals(db))
    .filter((d) => d.open)
    .map(({ id, title, customerName }) => ({ id, title, customerName }));
}
const daySchema = z.object({
  date: requiredDate("日付"),
  expectedRevision: revision.optional(),
  rows: z.array(
    z
      .object({
        dealId: id.nullish(),
        categoryId: id.nullish(),
        minutes: z.number().int().min(0).max(1440),
        note: z.string().trim().max(200).nullish(),
      })
      .refine((r) => Boolean(r.dealId) !== Boolean(r.categoryId), "案件か社内業務を選んでください"),
  ),
});
const saveSchema = z.object({
  userId: id.optional(),
  reason: z.string().trim().max(500).optional(),
  days: z.array(daySchema).min(1),
});
export type WorkHoursInput = z.input<typeof saveSchema>;
export function workKey(row: { dealId?: string | null; categoryId?: string | null }) {
  return row.dealId ? "d:" + row.dealId : "c:" + row.categoryId;
}
export function saveWorkHours(
  db: Db,
  input: unknown,
  options: ActorOptions & { replaceDay?: true },
) {
  return runInTransaction(db, async (tx) => {
    const { days, userId: targetId, reason } = saveSchema.parse(input);
    const integration = isIntegrationActor(options.actor);
    if (integration && !targetId) throw new SettingsError("利用者を指定してください");
    const email = integration
      ? (await tx.user.findUnique({ where: { id: targetId! }, select: { email: true } }))?.email
      : options.actor;
    if (!email) throw new SettingsError("利用者が見つかりません");
    const { user, closed } = await lock(tx, { actor: email }, false, false);
    const userId = targetId ?? user.id;
    if (integration && userId !== user.id) throw new SettingsError("利用者が見つかりません");
    if (userId !== user.id) {
      if (user.role !== "owner" || !reason)
        throw new SettingsError("代理修正には管理者権限と理由が必要です");
      await tx.$queryRaw`SELECT id FROM app_user WHERE id=${userId} FOR SHARE`;
      const target = await tx.user.findUnique({
        where: { id: userId },
        select: { isActive: true, employee: { select: { leftOn: true } } },
      });
      if (
        !target ||
        (target.isActive &&
          (!target.employee?.leftOn || fromDbDate(target.employee.leftOn) >= todayInJapan()))
      )
        throw new SettingsError("代理修正は無効な利用者と退職者に限ります");
    }
    const dates = days.map((d) => d.date).sort();
    if (new Set(dates).size !== dates.length) throw new SettingsError("日付が重複しています");
    const today = todayInJapan();
    for (const day of days) {
      if (day.date > today) throw new SettingsError(day.date + " は今日より後です");
      if (closed && day.date <= closed) throw new SettingsError(day.date + " は確定済みです");
      if (day.rows.reduce((n, r) => n + r.minutes, 0) > 1440)
        throw new SettingsError(day.date + " の合計は24時間以内にしてください");
      if (new Set(day.rows.map(workKey)).size !== day.rows.length)
        throw new SettingsError("同じ業務が重複しています");
    }
    // A missing day also needs a lock. Insert in date order before reading any revisions.
    const workDates = dates.map(toDbDate);
    await tx.workHourDay.createMany({
      data: workDates.map((workDate) => ({ userId, workDate })),
      skipDuplicates: true,
    });
    const versions = await tx.$queryRaw<
      { work_date: Date; revision: number }[]
    >`SELECT work_date,revision FROM work_hour_day WHERE user_id=${userId} AND work_date IN (${Prisma.join(workDates)}) ORDER BY work_date FOR UPDATE`;
    const byDate = new Map(versions.map((v) => [fromDbDate(v.work_date), v.revision]));
    for (const day of days) {
      const current = byDate.get(day.date)!;
      if (
        ((!integration && !options.replaceDay) || day.expectedRevision !== undefined) &&
        current !== day.expectedRevision
      )
        throw new RevisionConflict(
          day.date + " の工数が変更されました。画面を読み込み直してください",
        );
    }
    const dealIds = days.flatMap((day) =>
      day.rows.flatMap((row) => (row.dealId ? [row.dealId] : [])),
    );
    if (dealIds.length)
      await tx.$queryRaw`SELECT c.id FROM customer c JOIN deal d ON d.customer_id=c.id WHERE d.id=ANY(${dealIds}::text[]) ORDER BY c.id FOR SHARE OF c`;
    const [existing, deals, categories] = await Promise.all([
      tx.workHour.findMany({ where: { userId, workDate: { in: workDates } } }),
      hourDeals(tx),
      tx.workCategory.findMany({ where: { isActive: true }, select: { id: true } }),
    ]);
    const allowed = new Set([
      ...deals.filter((d) => d.open).map((d) => "d:" + d.id),
      ...categories.map((c) => "c:" + c.id),
    ]);
    const audit: AuditEntry[] = [];
    for (const day of days) {
      const workDate = toDbDate(day.date);
      const previous = new Map(
        existing.filter((r) => fromDbDate(r.workDate) === day.date).map((r) => [workKey(r), r]),
      );
      const next = new Map(day.rows.filter((r) => r.minutes > 0).map((r) => [workKey(r), r]));
      const count = audit.length;
      for (const key of new Set([...previous.keys(), ...next.keys()])) {
        const old = previous.get(key),
          row = next.get(key);
        const before = old && !old.deletedAt ? old.minutes : 0;
        const minutes = row?.minutes ?? 0,
          note = row?.note || null;
        const changedNote = (before ? old?.note : null) !== note;
        if (before === minutes && !changedNote) continue;
        if (row?.dealId && deals.some((d) => d.id === row.dealId && d.erased))
          throw new SettingsError("個人情報を消去した案件です");
        if (!before && !allowed.has(key))
          throw new SettingsError(day.date + " に追加できない案件・社内業務です");
        const target = {
          dealId: row?.dealId ?? old?.dealId ?? null,
          categoryId: row?.categoryId ?? old?.categoryId ?? null,
        };
        const entityId = old?.id ?? newId();
        if (old)
          await tx.workHour.update({
            where: { id: old.id },
            data: row ? { minutes, note, deletedAt: null } : { deletedAt: new Date() },
          });
        else
          await tx.workHour.create({
            data: { id: entityId, userId, workDate, ...target, minutes, note },
          });
        audit.push({
          actor: options.actor,
          entity: "work_hour",
          entityId,
          action: "work_hour.save",
          before: { minutes: before },
          after: {
            userId,
            date: day.date,
            ...target,
            minutes,
            ...(changedNote && { note: "変更あり" }),
          },
          reason: userId !== user.id ? reason! : null,
        });
      }
      if (audit.length !== count) {
        await tx.workHourDay.update({
          where: { userId_workDate: { userId, workDate } },
          data: { revision: { increment: 1 } },
        });
        byDate.set(day.date, byDate.get(day.date)! + 1);
      }
    }
    if (audit.length) await appendAuditLogs(tx, audit);
    return days.map(({ date }) => ({ date, revision: byDate.get(date)! }));
  });
}
export function setHoursClosedThrough(
  db: Db,
  input: { month: string | null; reason?: string; expectedClosed?: string | null },
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    const { company, closed } = await lock(tx, options, true);
    if (input.expectedClosed !== undefined && input.expectedClosed !== closed)
      throw new SettingsError("確定月が変更されました。画面を読み込み直してください");
    const through = input.month === null ? null : monthRange(input.month).to;
    if (through && through >= todayInJapan())
      throw new SettingsError("先月までの月を選んでください");
    if (through === closed) return;
    const reopen = !!closed && (!through || through < closed);
    const reason = reopen ? requiredText("理由", 500).parse(input.reason) : null;
    await tx.company.update({
      where: { id: company.id },
      data: { hoursClosedThrough: through ? toDbDate(through) : null },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "company",
      entityId: company.id,
      action: reopen ? "company.hours_reopen" : "company.hours_close",
      before: { through: closed },
      after: { through },
      reason,
    });
  });
}

export function saveDealHours(db: Db, dealId: string, input: unknown, options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    const { user } = await lock(tx, options, false);
    await tx.$queryRaw`SELECT id FROM deal WHERE id=${dealId} FOR UPDATE`;
    const { isOpen, plannedMinutes, expectedRevision } = z
      .object({
        isOpen: z.boolean().nullable(),
        plannedMinutes: z.number().int().min(0).max(2147483647).nullable(),
        expectedRevision: revision,
      })
      .parse(input);
    const deal = await tx.deal.findFirst({
      where: { id: dealId, deletedAt: null, customer: { deletedAt: null, erasedAt: null } },
      select: { dealHours: true },
    });
    if (!deal) throw new SettingsError("案件が見つかりません");
    const old = deal.dealHours;
    if ((old?.revision ?? 0) !== expectedRevision)
      throw new SettingsError("案件の工数設定が変更されました。画面を読み込み直してください");
    if (
      !old?.deletedAt &&
      (old?.isOpen ?? null) === isOpen &&
      (old?.plannedMinutes ?? null) === plannedMinutes
    )
      return;
    const data = { isOpen, plannedMinutes, deletedAt: null };
    await tx.dealHours.upsert({
      where: { dealId },
      create: { dealId, createdById: user.id, ...data },
      update: { ...data, revision: { increment: 1 } },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "deal_hours",
      entityId: dealId,
      action: "deal_hours.save",
      before: { isOpen: old?.isOpen, plannedMinutes: old?.plannedMinutes },
      after: data,
    });
  });
}
export function saveDealHoursForm(tx: Tx, dealId: string, input: unknown, options: ActorOptions) {
  const form = z
    .object({
      hoursRevision: z.coerce.number(),
      isOpen: z.enum(["auto", "yes", "no"]),
      plannedHours: z.string().trim(),
    })
    .parse(input);
  const plannedMinutes = form.plannedHours ? parseHours(form.plannedHours, 2147483647) : null;
  if (form.plannedHours && plannedMinutes === null)
    throw new SettingsError("予定の工数は時間で入力してください");
  return saveDealHours(
    tx,
    dealId,
    {
      expectedRevision: form.hoursRevision,
      plannedMinutes,
      isOpen: form.isOpen === "auto" ? null : form.isOpen === "yes",
    },
    options,
  );
}

export function saveWorkCategory(db: Db, input: unknown, options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    const { user } = await lock(tx, options, true);
    if (user.role !== "owner") throw new SettingsError("社内業務の変更は管理者に限ります");
    const {
      id: categoryId,
      expectedRevision,
      ...data
    } = z
      .object({
        id: id.optional(),
        expectedRevision: revision.default(0),
        name: requiredText("社内業務"),
        position: z.number().int().min(0).max(2147483647),
        isActive: z.boolean(),
      })
      .parse(input);
    const old = categoryId ? await tx.workCategory.findUnique({ where: { id: categoryId } }) : null;
    if (categoryId && (!old || old.revision !== expectedRevision))
      throw new SettingsError("社内業務が変更されました。画面を読み込み直してください");
    if (
      data.isActive &&
      (await tx.workCategory.findFirst({
        where: { name: data.name, isActive: true, ...(categoryId && { id: { not: categoryId } }) },
      }))
    )
      throw new SettingsError("同じ名前の社内業務があります");
    if (
      old &&
      old.name === data.name &&
      old.position === data.position &&
      old.isActive === data.isActive
    )
      return;
    const row = old
      ? await tx.workCategory.update({
          where: { id: old.id },
          data: { ...data, revision: { increment: 1 } },
        })
      : await tx.workCategory.create({ data: { id: newId(), ...data } });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "work_category",
      entityId: row.id,
      action: old ? "work_category.update" : "work_category.create",
      before: old,
      after: row,
    });
  });
}

export async function hourRates(db: Db) {
  const rows = await db.hourRate.findMany({
    where: { deletedAt: null },
    orderBy: { fromMonth: "desc" },
    select: { id: true, amount: true, fromMonth: true },
  });
  return rows.map(({ id, amount, fromMonth }) => ({
    id,
    amount,
    month: fromDbDate(fromMonth).slice(0, 7),
  }));
}
// 記録は人・日ごとに増え続けるので、案件・月の合計は DB で出す。
function labourRows(db: Db) {
  return db.$queryRaw<{ dealId: string; month: string; minutes: number }[]>`
    SELECT h.deal_id AS "dealId", to_char(h.work_date, 'YYYY-MM') AS month, SUM(h.minutes)::int AS minutes
    FROM work_hour h JOIN deal d ON d.id = h.deal_id JOIN customer c ON c.id = d.customer_id
    WHERE h.deleted_at IS NULL AND d.deleted_at IS NULL AND c.deleted_at IS NULL
    GROUP BY 1, 2 ORDER BY 1, 2`;
}
export async function dealLabour(db: Db): Promise<DealLabour | null> {
  const company = await hoursCompany(db);
  if (!company?.hoursEnabled || !company.customersEnabled) return null;
  const [rates, rows, plans] = await Promise.all([
    hourRates(db),
    labourRows(db),
    db.dealHours.findMany({
      where: { deletedAt: null },
      select: { dealId: true, plannedMinutes: true, revision: true, isOpen: true },
    }),
  ]);
  const currentRate = rateForMonth(rates, todayInJapan().slice(0, 7));
  return {
    months: monthlyLabour(rows, rates),
    currentRate,
    plans: plans.map((p) => ({
      ...p,
      plannedCost: labourCost(p.plannedMinutes ?? 0, currentRate),
    })),
  };
}
const rateSchema = z.union([
  z.object({ id, remove: z.literal(true) }),
  z.object({
    id: id.optional(),
    month: z.string(),
    amount: positiveYen("時間単価").refine((n) => n <= 2n ** 63n - 1n, "単価が大きすぎます"),
  }),
]);
export async function estimateHourRate(db: Db, options: ActorOptions) {
  const { user } = await hoursAccess(db, options, true);
  if (!canSetHourRate(user))
    throw new SettingsError("時間単価の変更には顧客と給与の権限が必要です");
  return (await features.find((f) => f.payAverage)?.payAverage?.(db)) ?? null;
}

async function rateChange(db: Db, input: unknown, options: ActorOptions, write = false) {
  const { user, closed } = write
    ? await lock(db, options, true)
    : await hoursAccess(db, options, true);
  if (!canSetHourRate(user))
    throw new SettingsError("時間単価の変更には顧客と給与の権限が必要です");
  const change = rateSchema.parse(input);
  const rates = await hourRates(db);
  const old = rates.find((r) => r.id === change.id);
  if (change.id && !old) throw new SettingsError("時間単価が見つかりません");
  const next = "remove" in change ? null : { month: change.month, amount: change.amount };
  if (next) monthRange(next.month);
  if (closed && [old?.month, next?.month].some((m) => m && m <= closed.slice(0, 7)))
    throw new SettingsError("確定済みの月の単価は変更できません");
  const updated = rates.filter((r) => r.id !== change.id);
  if (next && updated.some((r) => r.month === next.month))
    throw new SettingsError("同じ月の時間単価があります");
  const rows = await labourRows(db);
  const before = monthlyLabour(rows, rates);
  const after = monthlyLabour(rows, next ? [...updated, next] : updated);
  const deals = new Set<string>();
  let difference = 0n;
  for (const [index, row] of before.entries()) {
    const cost = after[index]!.cost;
    if (row.cost !== cost) deals.add(row.dealId);
    difference += (cost ?? 0n) - (row.cost ?? 0n);
  }
  return { old, next, user, preview: { deals: deals.size, difference } };
}
export async function previewHourRate(db: Db, input: unknown, options: ActorOptions) {
  return (await rateChange(db, input, options)).preview;
}
export function saveHourRate(
  db: Db,
  input: unknown,
  options: ActorOptions,
  confirmed?: { deals: number; difference: bigint },
) {
  return runInTransaction(db, async (tx) => {
    const { old, next, user, preview } = await rateChange(tx, input, options, true);
    if (
      confirmed &&
      (preview.deals !== confirmed.deals || preview.difference !== confirmed.difference)
    )
      throw new SettingsError("人件費の差が変わりました。もう一度確認してください");
    if (old && old.month === next?.month && old.amount === next.amount) return preview;
    const entityId = old?.id ?? newId();
    if (next) {
      const data = { fromMonth: toDbDate(monthRange(next.month).from), amount: next.amount };
      if (old) await tx.hourRate.update({ where: { id: entityId }, data });
      else await tx.hourRate.create({ data: { ...data, id: entityId, createdById: user.id } });
    } else await tx.hourRate.update({ where: { id: entityId }, data: { deletedAt: new Date() } });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "hour_rate",
      entityId,
      action: !next ? "hour_rate.delete" : old ? "hour_rate.update" : "hour_rate.create",
      before: old,
      after: next,
    });
    return preview;
  });
}
