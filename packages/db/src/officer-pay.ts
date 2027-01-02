import { addDays, lastDayOfMonth, type CalendarDate, type Money } from "@niho-finance/ledger";
import {
  OFFICER_REVISION_REASONS,
  officerBonusDeadline,
  officerPayPeriods,
  parseYearMonth,
  reviewOfficerRevision,
  yearMonthOf,
  yearMonthParts,
  type YearMonth,
} from "@niho-finance/payroll";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { ActorOptions } from "./journal";
import { loadRuns } from "./payroll";
import { idField, nonNegativeYen, optionalDate, requiredDate } from "./schemas/fields";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

async function requireOfficer(db: Db, employeeId: string) {
  const row = await db.employee.findUnique({
    where: { payrollReady: true, id: employeeId },
    include: {
      officerTerms: true,
      officerRevisions: { orderBy: { firstPayMonth: "asc" } },
    },
  });
  if (row?.kind !== "officer") throw new SettingsError("役員の記録を開いてください");
  return row;
}

async function fiscalFor(db: Db, date: CalendarDate) {
  return db.fiscalYear.findFirst({
    where: { startDate: { lte: toDbDate(date) }, endDate: { gte: toDbDate(date) } },
    select: { no: true, startDate: true, endDate: true },
  });
}

function monthEnd(month: YearMonth) {
  const { year, month: number } = yearMonthParts(month);
  return lastDayOfMonth(year, number);
}

const BONUS_CANCELLED = "賞与の予定なし";

interface OfficerDeadline {
  ruleKey: string;
  title: string;
  dueDate: CalendarDate;
  note?: string;
}

async function storeOfficerDeadline(tx: Tx, slot: OfficerDeadline, actor: string) {
  const current = await tx.calendarItem.findFirst({
    where: { fiscalYearId: null, ruleKey: slot.ruleKey },
  });
  if (current?.completedAt && current.note !== BONUS_CANCELLED) return;
  const data = { title: slot.title, dueDate: toDbDate(slot.dueDate), note: slot.note ?? null };
  if (
    current &&
    !current.completedAt &&
    current.title === slot.title &&
    fromDbDate(current.dueDate) === slot.dueDate &&
    current.note === data.note
  )
    return;
  const saved = current
    ? await tx.calendarItem.update({
        where: { id: current.id },
        data: { ...data, completedAt: null, completedBy: null },
      })
    : await tx.calendarItem.create({
        data: { ...data, fiscalYearId: null, id: newId(), ruleKey: slot.ruleKey, kind: "filing" },
      });
  await appendAuditLog(tx, {
    actor,
    action: current ? "calendar_item.update" : "calendar_item.create",
    entity: "calendar_item",
    entityId: saved.id,
    after: { ruleKey: slot.ruleKey, dueDate: slot.dueDate },
  });
}

async function removeOpenOfficerDeadline(tx: Tx, ruleKey: string, actor: string) {
  const current = await tx.calendarItem.findFirst({
    where: { fiscalYearId: null, ruleKey, completedAt: null },
  });
  if (!current) return;
  await tx.calendarItem.delete({ where: { id: current.id } });
  await appendAuditLog(tx, {
    actor,
    action: "calendar_item.delete",
    entity: "calendar_item",
    entityId: current.id,
    before: current,
  });
}

export async function syncOfficerDeadlines(tx: Tx, employeeId: string, actor: string) {
  const row = await requireOfficer(tx, employeeId);
  if (!row.hiredOn) return;
  const hiredOn = fromDbDate(row.hiredOn);
  const terms = row.officerTerms;
  const prefix = `payroll.officer.${employeeId}`;
  const company = await tx.company.findFirst({ select: { foundedOn: true } });
  const foundedOn = company?.foundedOn ? fromDbDate(company.foundedOn) : null;
  // An officer entered with a 就任日 before the founding date serves from the founding date.
  const servesFrom = foundedOn && hiredOn < foundedOn ? foundedOn : hiredOn;
  for (const [event, date, label] of [
    ["appointment", row.hiredOn, "就任"],
    ["retirement", row.leftOn, "退任"],
    ["renewal", terms?.reappointedOn, "重任"],
  ] as const) {
    if (!date) continue;
    const ruleKey =
      event === "renewal" ? `${prefix}.renewal.${fromDbDate(date)}` : `${prefix}.${event}`;
    if (event === "appointment" && foundedOn && fromDbDate(date) <= foundedOn) {
      await removeOpenOfficerDeadline(tx, ruleKey, actor);
      continue;
    }
    await storeOfficerDeadline(
      tx,
      {
        ruleKey,
        title: `${row.name} 役員変更の登記（${label}）`,
        dueDate: addDays(fromDbDate(date), 14),
      },
      actor,
    );
  }
  if (
    (row.basePay > 0n || row.officerRevisions.some(({ amount }) => amount > 0n)) &&
    !row.socialInsured
  ) {
    // An employment record may already have a deadline from when social insurance was recorded.
    await storeOfficerDeadline(
      tx,
      {
        ruleKey: `payroll.hire.${employeeId}.social_insurance`,
        title: `${row.name} 健康保険・厚生年金の資格取得届`,
        dueDate: addDays(servesFrom, 5),
      },
      actor,
    );
  }
  const dutiesFrom = terms?.reappointedOn ? fromDbDate(terms.reappointedOn) : servesFrom;
  const fiscal = await fiscalFor(tx, dutiesFrom);
  if (!fiscal) return;
  const start = fromDbDate(fiscal.startDate);
  const bonusKey = `${prefix}.advance_bonus.${start}.${dutiesFrom}`;
  if (!terms?.bonusPlanned) {
    const open = await tx.calendarItem.findFirst({
      where: {
        fiscalYearId: null,
        ruleKey: bonusKey,
        completedAt: null,
      },
    });
    if (!open) return;
    await tx.calendarItem.update({
      where: { id: open.id },
      data: { completedAt: new Date(), completedBy: actor, note: BONUS_CANCELLED },
    });
    await appendAuditLog(tx, {
      actor,
      action: "calendar_item.complete",
      entity: "calendar_item",
      entityId: open.id,
      reason: BONUS_CANCELLED,
    });
    return;
  }
  const dates = officerBonusDeadline({
    fiscalStart: start,
    dutiesFrom,
    resolutionOn: fromDbDateOrNull(terms.resolutionOn),
    foundedOn: foundedOn === dutiesFrom ? foundedOn : null,
    extraordinaryOn: fromDbDateOrNull(terms.extraordinaryOn),
  });
  const midTerm = dutiesFrom > start;
  const note =
    midTerm && !terms.extraordinaryOn && dates.extraordinary > dates.regular
      ? `要確認。通常は ${dates.regular}、臨時改定事由に当たる場合は ${dates.extraordinary}`
      : null;
  await storeOfficerDeadline(
    tx,
    {
      ruleKey: bonusKey,
      title: `${row.name} 事前確定届出給与に関する届出書`,
      dueDate: dates.dueDate,
      ...(note ? { note } : {}),
    },
    actor,
  );
}

/**
 * The officers' deadlines after the founding date (the first day of 第 1 期) was corrected. The key
 * of the 事前確定届出給与 notice carries that day and the day the duties began: its row moves with
 * them and keeps its completion.
 */
export async function syncOfficerDeadlinesOnFounding(
  tx: Tx,
  { from, to }: { from: CalendarDate; to: CalendarDate },
  actor: string,
): Promise<void> {
  const officers = await tx.employee.findMany({
    where: { payrollReady: true, kind: "officer" },
    select: { id: true, hiredOn: true },
  });
  for (const { id, hiredOn } of officers) {
    const prefix = `payroll.officer.${id}.advance_bonus.`;
    const notices = await tx.calendarItem.findMany({
      where: { fiscalYearId: null, ruleKey: { startsWith: `${prefix}${from}.` } },
    });
    for (const before of notices) {
      const began = before.ruleKey!.slice(`${prefix}${from}.`.length);
      // Duties that began with the company begin on the corrected day, or on a later 就任日.
      const appointed = began === from && hiredOn ? fromDbDate(hiredOn) : began;
      const ruleKey = `${prefix}${to}.${appointed < to ? to : appointed}`;
      const after = await tx.calendarItem.update({ where: { id: before.id }, data: { ruleKey } });
      await appendAuditLog(tx, {
        actor,
        action: "calendar_item.update",
        entity: "calendar_item",
        entityId: before.id,
        before,
        after,
      });
    }
    await syncOfficerDeadlines(tx, id, actor);
  }
}

const termsInput = z.object({
  employeeId: idField("役員"),
  resolutionOn: optionalDate("決議日"),
  reappointedOn: optionalDate("重任日"),
  extraordinaryOn: optionalDate("臨時改定事由の発生日"),
  bonusPlanned: z.boolean(),
});

export async function saveOfficerTerms(db: Db, values: unknown, { actor }: ActorOptions) {
  const { employeeId, ...input } = termsInput.parse(values);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const employee = await requireOfficer(tx, employeeId);
    if (!employee.hiredOn) throw new SettingsError("従業員台帳で就任日を登録してください");
    const hiredOn = fromDbDate(employee.hiredOn);
    if (
      input.reappointedOn &&
      (input.reappointedOn < hiredOn ||
        (employee.leftOn && input.reappointedOn > fromDbDate(employee.leftOn)))
    ) {
      throw new SettingsError("重任日は就任日と退任日の間にしてください", {
        field: "reappointedOn",
      });
    }
    const data = {
      resolutionOn: input.resolutionOn ? toDbDate(input.resolutionOn) : null,
      reappointedOn: input.reappointedOn ? toDbDate(input.reappointedOn) : null,
      extraordinaryOn: input.extraordinaryOn ? toDbDate(input.extraordinaryOn) : null,
      bonusPlanned: input.bonusPlanned,
    };
    await tx.officerTerms.upsert({
      where: { employeeId },
      create: { employeeId, ...data },
      update: data,
    });
    await syncOfficerDeadlines(tx, employeeId, actor);
    await appendAuditLog(tx, {
      actor,
      action: "officer_terms.update",
      entity: "employee",
      entityId: employeeId,
      before: employee.officerTerms,
      after: input,
    });
  });
}

const revisionInput = z.object({
  employeeId: idField("役員"),
  decisionOn: requiredDate("決議日"),
  firstPayMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  amount: nonNegativeYen("月額"),
  reason: z.enum(OFFICER_REVISION_REASONS),
});

async function planRevision(db: Db, values: unknown) {
  const input = revisionInput.parse(values);
  const firstPayMonth = parseYearMonth(input.firstPayMonth);
  const row = await requireOfficer(db, input.employeeId);
  const fiscal = await fiscalFor(db, monthEnd(firstPayMonth));
  if (!fiscal)
    throw new SettingsError("支払月の会計期間を登録してください", { field: "firstPayMonth" });
  const decisionEnd = monthEnd(firstPayMonth);
  if (
    input.decisionOn > decisionEnd ||
    (row.hiredOn && firstPayMonth < yearMonthOf(fromDbDate(row.hiredOn))) ||
    (row.leftOn && firstPayMonth > yearMonthOf(fromDbDate(row.leftOn)))
  ) {
    throw new SettingsError("就任・退任と決議の日に合わせ、最初に払う月を確かめてください", {
      field: "firstPayMonth",
    });
  }
  const previous = row.officerRevisions
    .filter((entry) => entry.firstPayMonth < firstPayMonth)
    .at(-1);
  const first =
    input.reason === "appointment" &&
    row.hiredOn &&
    yearMonthOf(fromDbDate(row.hiredOn)) === firstPayMonth &&
    !previous;
  const review = reviewOfficerRevision(
    { ...input, firstPayMonth },
    fromDbDate(fiscal.startDate),
    first ? null : (previous?.amount ?? row.basePay),
  );
  return { input, firstPayMonth, review };
}

export async function previewOfficerRevision(db: Db, values: unknown) {
  return (await planRevision(db, values)).review;
}

export async function saveOfficerRevision(db: Db, values: unknown, { actor }: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const { input, firstPayMonth, review } = await planRevision(tx, values);
    if (review.warning === "invalid_appointment")
      throw new SettingsError("新任は就任月の初めの額だけに選べます", { field: "reason" });
    if (review.warning === "deterioration_requires_reduction")
      throw new SettingsError("業績悪化の理由は減額時に選んでください", { field: "reason" });
    const { employeeId, decisionOn, ...rest } = input;
    const confirmed = (await loadRuns(tx)).find(
      (run) =>
        run.payMonth >= firstPayMonth && run.items.some((item) => item.employeeId === employeeId),
    );
    if (confirmed)
      throw new SettingsError("確定済みの支給に影響します。支払月を確かめてください", {
        field: "firstPayMonth",
      });
    const key = { employeeId_firstPayMonth: { employeeId, firstPayMonth } };
    const before = await tx.officerPayRevision.findUnique({ where: key });
    const data = { amount: rest.amount, reason: rest.reason, decisionOn: toDbDate(decisionOn) };
    await tx.officerPayRevision.upsert({
      where: key,
      create: { employeeId, firstPayMonth, ...data },
      update: data,
    });
    await appendAuditLog(tx, {
      actor,
      action: before ? "officer_pay_revision.update" : "officer_pay_revision.create",
      entity: "employee",
      entityId: employeeId,
      before,
      after: { ...data, firstPayMonth, decisionOn },
    });
    await syncOfficerDeadlines(tx, employeeId, actor);
    return review;
  });
}

export async function loadOfficerPay(db: Db, employeeId: string) {
  const employee = await requireOfficer(db, employeeId);
  const terms = employee.officerTerms;
  const [runs, deadlines] = await Promise.all([
    loadRuns(db),
    db.calendarItem.findMany({
      where: {
        OR: [
          { ruleKey: { startsWith: `payroll.officer.${employeeId}.` } },
          { ruleKey: `payroll.hire.${employeeId}.social_insurance` },
        ],
      },
      orderBy: { dueDate: "asc" },
    }),
  ]);
  const paid = runs.flatMap(({ payMonth, items }) => {
    const item = items.find((entry) => entry.employeeId === employeeId);
    return item
      ? [{ month: payMonth, amount: item.input.breakdown?.basePay ?? item.input.taxablePay }]
      : [];
  });
  const fiscal = await Promise.all(
    employee.officerRevisions.map((revision) =>
      fiscalFor(db, monthEnd(parseYearMonth(revision.firstPayMonth))),
    ),
  );
  const revisions = employee.officerRevisions.map((row, index, all) => {
    const reason = OFFICER_REVISION_REASONS.find((entry) => entry === row.reason) ?? "regular";
    const item = {
      ...row,
      reason,
      decisionOn: fromDbDate(row.decisionOn),
      firstPayMonth: parseYearMonth(row.firstPayMonth),
    };
    const year = fiscal[index];
    const before = reason === "appointment" ? null : (all[index - 1]?.amount ?? employee.basePay);
    return {
      ...item,
      review: year ? reviewOfficerRevision(item, fromDbDate(year.startDate), before) : null,
    };
  });
  const variance = paid.filter(({ month, amount }, index) => {
    const revised = revisions.filter(({ firstPayMonth }) => firstPayMonth <= month).at(-1);
    const previous = paid[index - 1];
    if (revised) return revised.amount !== amount;
    return previous ? previous.amount !== amount : false;
  });
  return {
    employeeId,
    name: employee.name,
    basePay: employee.basePay,
    hiredOn: fromDbDateOrNull(employee.hiredOn),
    leftOn: fromDbDateOrNull(employee.leftOn),
    terms: {
      resolutionOn: fromDbDateOrNull(terms?.resolutionOn ?? null),
      reappointedOn: fromDbDateOrNull(terms?.reappointedOn ?? null),
      extraordinaryOn: fromDbDateOrNull(terms?.extraordinaryOn ?? null),
      bonusPlanned: terms?.bonusPlanned ?? false,
    },
    deadlines: deadlines
      .filter(({ note }) => note !== BONUS_CANCELLED)
      .map((row) => ({ ...row, dueDate: fromDbDate(row.dueDate) })),
    revisions,
    payments: officerPayPeriods(paid),
    variance,
  };
}

export async function officerAmountsAt(db: Db, month: YearMonth) {
  const rows = await db.officerPayRevision.findMany({
    where: { firstPayMonth: { lte: month } },
    orderBy: [{ firstPayMonth: "asc" }, { employeeId: "asc" }],
    select: { employeeId: true, amount: true },
  });
  return new Map<string, Money>(rows.map(({ employeeId, amount }) => [employeeId, amount]));
}
