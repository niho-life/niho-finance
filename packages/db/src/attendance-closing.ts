import { createHash } from "node:crypto";
import { addDays, type CalendarDate } from "@niho-finance/ledger";
import {
  calculateAttendanceMonth,
  isScheduledDay,
  overtimeLimits,
  overtimeYearStart,
  parseYearMonth,
  shiftYearMonth,
  wageCutoffForPayment,
  yearMonthOf,
  type InsuranceAbsence,
  type YearMonth,
} from "@niho-finance/payroll";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import type { ExpenseReportActor as Actor } from "./expense-reports";
import { absencesByEmployee } from "./payroll-absences";
import { requiredText } from "./schemas";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import { authorize, lockEmployee, settingsOf, workMonths, type WorkSettings } from "./workdays";

type MonthRow = Awaited<ReturnType<typeof workMonths>>[number];
type Query = { month: YearMonth; actor: Actor };

function averageMinutes(row: MonthRow, configured: number | null) {
  const { settings, terms, companyHolidays } = row;
  if (
    configured &&
    terms.startMinutes === settings.workStartMinutes &&
    terms.endMinutes === settings.workEndMinutes &&
    terms.breakMinutes === settings.breakMinutes &&
    terms.weekdays.join() === settings.weekdays.join()
  )
    return configured;
  const year = row.month.slice(0, 4);
  let count = 0;
  for (let date = `${year}-01-01` as CalendarDate; date <= `${year}-12-31`; date = addDays(date, 1))
    if (isScheduledDay(date, terms, companyHolidays)) count++;
  return Math.trunc((count * (terms.endMinutes - terms.startMinutes - terms.breakMinutes)) / 12);
}

function calculate(row: MonthRow, absences: InsuranceAbsence[], average: number | null) {
  const { terms, period, now } = row;
  return calculateAttendanceMonth({
    period,
    now,
    weekStart: row.settings.weekStart,
    weeklyLimitMinutes: row.settings.weeklyLimitMinutes,
    overtimeExempt: terms.overtimeExempt,
    averageWorkMinutes: averageMinutes(row, average),
    days: row.days.map(({ workDate: date, day, type, employed, revision, corrections }) => ({
      date,
      day,
      type,
      employed,
      scheduledMinutes: terms.endMinutes - terms.startMinutes - terms.breakMinutes,
      recorded: revision > 0,
      pending: corrections.some((c) => c.status === "pending"),
      onLeave: absences.some(
        (a) => a.from <= date && date <= a.through && !a.workedOn.includes(date),
      ),
    })),
  });
}

async function payMonthFor(db: Db, month: YearMonth, settings: WorkSettings) {
  const automatic = settings.attendancePayMonthOffset === null;
  let offset = settings.attendancePayMonthOffset ?? (settings.wageClosingDay === 31 ? 1 : 0);
  if (automatic) {
    const run = await db.payrollRun.findFirst({
      orderBy: { paymentDate: "desc" },
      select: { paymentDate: true },
    });
    if (run) {
      const payment = fromDbDate(run.paymentDate);
      const cutoff = wageCutoffForPayment(payment, settings.wageClosingDay);
      offset = cutoff && yearMonthOf(cutoff) !== yearMonthOf(payment) ? 1 : 0;
    }
  }
  return { payMonth: shiftYearMonth(month, offset), offset, automatic };
}

async function preview(db: Db, month: YearMonth, ids?: string[]) {
  const settings = await settingsOf(db);
  const payment = await payMonthFor(db, month, settings);
  const rows = await workMonths(db, settings, [month], ids, true);
  const employeeIds = rows.map((row) => row.employeeId);
  const { payMonth } = payment;
  const [absences, company, run, summaries, earlier] = await Promise.all([
    absencesByEmployee(db, employeeIds),
    db.payrollSettings.findUnique({ where: { id: 1 }, select: { averageWorkMinutes: true } }),
    db.payrollRun.findUnique({ where: { payMonth }, select: { id: true } }),
    db.attendanceSummary.findMany({ where: { payMonth, employeeId: { in: employeeIds } } }),
    db.attendanceDay.findMany({
      where: {
        employeeId: { in: employeeIds },
        workDate: { lt: toDbDate(rows.map((row) => row.period.start).sort()[0] ?? `${month}-01`) },
      },
      select: { employeeId: true, workDate: true },
    }),
  ]);
  const employees = rows.map((row) => {
    const { employeeId: id, name, period, history, closing, now } = row;
    const leave = absences.get(id) ?? [];
    const result = closing
      ? {
          summary: closing.summary as ReturnType<typeof calculate>["summary"],
          days: closing.days as ReturnType<typeof calculate>["days"],
          reasons: [] as string[],
          warnings: [] as string[],
        }
      : calculate(row, leave, company?.averageWorkMinutes ?? null);
    const { reasons } = result;
    if (closing) reasons.push("締め済みです");
    if (
      !row.recordsAttendance ||
      !row.days.some((d) => d.employed && d.workDate >= period.start && d.workDate <= period.end)
    )
      reasons.push("勤怠の記録対象外です");
    if (period.end >= todayInJapan(now)) reasons.push("締め期間が終わっていません");
    if (history.some((c) => c.month > month)) reasons.push("後の月に締め済みの勤怠があります");
    if (
      earlier.some(
        (d) =>
          d.employeeId === id &&
          d.workDate < toDbDate(period.start) &&
          !history.some((c) => c.startsOn <= d.workDate && d.workDate <= c.endsOn),
      )
    )
      reasons.push("前の月に未締めの勤務記録があります");
    const existing = summaries.find((s) => s.employeeId === id);
    const source = existing?.source;
    const imported = source === "csv";
    if (
      !closing &&
      (source === "closing" || history.some((c) => c.payMonth === payMonth && c.month !== month))
    )
      reasons.push("同じ支給月に別の締めがあります");
    const applied = closing?.applied ?? !run;
    const version = createHash("sha256")
      .update(
        JSON.stringify([
          month,
          id,
          name,
          period,
          payment,
          applied,
          existing,
          row.terms,
          row.days,
          leave,
          result,
        ]),
      )
      .digest("hex")
      .slice(0, 16);
    return {
      id,
      name,
      period,
      ...payment,
      payMonth: closing?.payMonth ?? payMonth,
      applied,
      imported,
      closed: !!closing,
      ...result,
      version,
    };
  });
  return { month, ...payment, employees };
}

export async function previewAttendanceClosing(db: Db, { month, actor }: Query) {
  await authorize(db, actor, "company");
  return preview(db, parseYearMonth(month));
}

async function lockEmployees(tx: Tx, actor: Actor, ids: string[]) {
  await authorize(tx, actor, "company");
  if (!ids.length || new Set(ids).size !== ids.length)
    throw new SettingsError("従業員を選び直してください");
  await lockSettings(tx, "payroll");
  for (const id of [...ids].sort()) await lockEmployee(tx, id);
}

async function audit(
  tx: Tx,
  actor: Actor,
  month: YearMonth,
  count: number,
  operation: "close" | "reopen",
) {
  await appendAuditLog(tx, {
    actor: actor.email,
    entity: "attendance_closing",
    action: `attendance_closing.${operation}`,
    entityId: month,
    after: { month, count },
  });
}

export function closeAttendance(
  db: Db,
  input: {
    month: YearMonth;
    employees: readonly { id: string; version: string }[];
    replaceImported?: boolean;
  },
  actor: Actor,
) {
  return runInTransaction(db, async (tx) => {
    const month = parseYearMonth(input.month);
    const ids = input.employees.map((row) => row.id);
    await lockEmployees(tx, actor, ids);
    const { employees, payMonth } = await preview(tx, month, ids);
    if (
      employees.some((row) => input.employees.find((e) => e.id === row.id)?.version !== row.version)
    )
      throw new SettingsError("内容が変わりました。もう一度確認してください");
    const errors = employees.flatMap((row) => {
      const reasons = [...row.reasons];
      if (row.applied && row.imported && !input.replaceImported)
        reasons.push("取込済みの勤怠があります。置き換えを確認してください");
      return reasons.length ? [`${row.name} ${reasons.join("、")}`] : [];
    });
    if (errors.length) throw new SettingsError(errors.join("。"));
    for (const { id: employeeId, period, applied, summary, days } of employees) {
      const data = {
        startsOn: toDbDate(period.start),
        endsOn: toDbDate(period.end),
        payMonth,
        applied,
        summary: toAuditJson(summary),
        days: toAuditJson(days),
        closedBy: actor.id,
        closedAt: new Date(),
        reopenedBy: null,
        reopenedAt: null,
        reopenReason: null,
      };
      await tx.attendanceClosing.upsert({
        where: { employeeId_month: { employeeId, month } },
        create: { employeeId, month, ...data },
        update: data,
      });
      if (applied) {
        const values = { ...summary, source: "closing" as const };
        await tx.attendanceSummary.upsert({
          where: { payMonth_employeeId: { payMonth, employeeId } },
          create: { employeeId, payMonth, ...values },
          update: values,
        });
      }
    }
    await audit(tx, actor, month, employees.length, "close");
    return { month, payMonth, employees };
  });
}

export function reopenAttendance(
  db: Db,
  input: { month: YearMonth; employeeIds: readonly string[]; reason: string },
  actor: Actor,
) {
  return runInTransaction(db, async (tx) => {
    const month = parseYearMonth(input.month);
    const employeeIds = [...input.employeeIds];
    await lockEmployees(tx, actor, employeeIds);
    const reopenReason = requiredText("解除の理由", 500).parse(input.reason);
    const rows = await tx.attendanceClosing.findMany({
      where: { employeeId: { in: employeeIds }, reopenedAt: null, month: { gte: month } },
    });
    if (rows.length !== employeeIds.length || rows.some((row) => row.month !== month))
      throw new SettingsError("いちばん新しい締めから解除してください");
    const paid = await tx.payrollRun.findFirst({
      where: { payMonth: { in: rows.filter((row) => row.applied).map((row) => row.payMonth) } },
      select: { id: true },
    });
    if (paid) throw new SettingsError("支給が確定しているため締めを解除できません");
    for (const { employeeId, payMonth, applied } of rows) {
      if (applied)
        await tx.attendanceSummary.delete({
          where: { payMonth_employeeId: { payMonth, employeeId }, source: "closing" },
        });
      await tx.attendanceClosing.update({
        where: { employeeId_month: { employeeId, month } },
        data: { reopenedBy: actor.id, reopenedAt: new Date(), reopenReason },
      });
    }
    await audit(tx, actor, month, rows.length, "reopen");
    return { month, count: rows.length };
  });
}

export async function loadOvertimeLimits(db: Db, input: Query) {
  await authorize(db, input.actor, "company");
  const month = parseYearMonth(input.month);
  const settings = await settingsOf(db);
  const start = overtimeYearStart(month, settings.overtimeStartMonth);
  const first = shiftYearMonth(month, -5);
  const months: YearMonth[] = [];
  for (let m = first < start ? first : start; m <= month; m = shiftYearMonth(m, 1)) months.push(m);
  const rows = await workMonths(db, settings, months, undefined, true);
  const targets = rows.filter((row) => row.month === month && !row.terms.overtimeExempt);
  return targets.map(({ employeeId, name }) => {
    const history = rows
      .filter((row) => row.employeeId === employeeId)
      .map((row) => {
        if (row.closing) {
          const { overtimeMinutes, holidayMinutes } = row.closing.summary as {
            overtimeMinutes: number;
            holidayMinutes: number;
          };
          return { month: row.month, overtimeMinutes, holidayMinutes };
        }
        const today = todayInJapan(row.now);
        const period = { ...row.period, end: row.period.end > today ? today : row.period.end };
        const { summary } = calculate({ ...row, period }, [], null);
        return {
          month: row.month,
          overtimeMinutes: summary.overtimeMinutes,
          holidayMinutes: summary.holidayMinutes,
        };
      });
    return { employeeId, name, limits: overtimeLimits(month, history, settings) };
  });
}
