import { createHash } from "node:crypto";
import { addDays, type CalendarDate } from "@niho-finance/ledger";
import {
  calculateAttendanceMonth,
  isScheduledDay,
  monthOfWorkDate,
  workPeriod,
  workDateOf,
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
import { getCompanyFeatures } from "./company-features";
import { absencesByEmployee } from "./payroll-absences";
import { requiredText } from "./schema-fields";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import {
  authorize,
  periodFor,
  periodMonth,
  lockEmployee,
  settingsOf,
  workMonths,
  type WorkSettings,
} from "./workdays";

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

function calculate(
  row: MonthRow,
  absences: InsuranceAbsence[],
  average: number | null,
  limitsOnly = false,
) {
  const { terms, period, now } = row;
  // 上限判定は実労働だけを使う。給与用の年平均は計算しない。
  return calculateAttendanceMonth({
    period,
    now,
    weekStart: row.settings.weekStart,
    weeklyLimitMinutes: row.settings.weeklyLimitMinutes,
    overtimeExempt: terms.overtimeExempt,
    payType: row.payType,
    averageWorkMinutes: limitsOnly
      ? terms.endMinutes - terms.startMinutes - terms.breakMinutes
      : averageMinutes(row, average),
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

export async function payMonthFor(
  db: Db,
  month: YearMonth,
  settings: Pick<WorkSettings, "attendancePayMonthOffset" | "wageClosingDay">,
) {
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
  const features = getCompanyFeatures(db);
  const [pendingLeaves, absences, company, run, summaries, earlier] = await Promise.all([
    features.then(({ paidLeave }) =>
      paidLeave
        ? db.leaveRequest.findMany({
            where: { employeeId: { in: employeeIds }, status: "pending" },
            select: { employeeId: true, dates: true },
          })
        : [],
    ),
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
  const { payroll } = await features;
  const closed = rows.flatMap(({ closing }) => (closing ? [closing] : []));
  const [paid, closers] = await Promise.all([
    db.payrollRun.findMany({
      where: { payMonth: { in: closed.map((c) => c.payMonth) } },
      select: { payMonth: true },
    }),
    db.user.findMany({
      where: { id: { in: closed.map((c) => c.closedBy) } },
      select: { id: true, name: true },
    }),
  ]);
  const employees = rows.map((row) => {
    const { employeeId: id, name, period, history, closing, now } = row;
    const leave = absences.get(id) ?? [];
    const result = closing
      ? {
          summary: {
            scheduledOvertimeMinutes: 0,
            ...(closing.summary as Omit<
              ReturnType<typeof calculate>["summary"],
              "scheduledOvertimeMinutes"
            >),
          },
          days: closing.days as ReturnType<typeof calculate>["days"],
          reasons: [] as string[],
          warnings: [] as string[],
        }
      : calculate(row, leave, company?.averageWorkMinutes ?? null);
    const { reasons } = result;
    const end = row.days.find((d) => d.workDate === period.end)?.day.end;
    const nextDayType = closing
      ? closing.nextDayType
      : end && workDateOf(new Date(Date.parse(end) - 1)) > period.end
        ? row.days.find((d) => d.workDate === addDays(period.end, 1))!.type
        : null;
    const prior = earlier.find(
      (d) =>
        d.employeeId === id &&
        d.workDate < toDbDate(period.start) &&
        !history.some((c) => c.startsOn <= d.workDate && d.workDate <= c.endsOn),
    );
    if (closing) reasons.push("締め済みです");
    if (
      !closing &&
      pendingLeaves.some(
        (r) =>
          r.employeeId === id &&
          r.dates.some((d) => fromDbDate(d) >= period.start && fromDbDate(d) <= period.end),
      )
    )
      reasons.push("承認待ちの休暇申請があります");
    if (
      !row.recordsAttendance ||
      !row.days.some((d) => d.employed && d.workDate >= period.start && d.workDate <= period.end)
    )
      reasons.push("勤怠の記録対象外です");
    if (period.end >= todayInJapan(now)) reasons.push("締め期間が終わっていません");
    if (history.some((c) => c.month > month)) reasons.push("後の月に締め済みの勤怠があります");
    if (prior) reasons.push("前の月に未締めの勤務記録があります");
    const existing = summaries.find((s) => s.employeeId === id);
    const source = existing?.source;
    const imported = source === "csv";
    if (
      !closing &&
      (source === "closing" || history.some((c) => c.payMonth === payMonth && c.month !== month))
    )
      reasons.push(payroll ? "同じ支給月に別の締めがあります" : "同じ集計月に別の締めがあります");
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
          row.payType,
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
      nextDayType,
      ...payment,
      payMonth: closing?.payMonth ?? payMonth,
      applied,
      imported,
      closed: !!closing,
      confirmed: closing ? paid.some((r) => r.payMonth === closing.payMonth) : !!run,
      canReopen:
        !!closing &&
        history.at(-1)?.month === month &&
        !paid.some((r) => r.payMonth === closing.payMonth),
      closedOn: closing ? todayInJapan(closing.closedAt) : null,
      closer: closing ? closers.find((u) => u.id === closing.closedBy)?.name : null,
      prior: prior
        ? {
            date: fromDbDate(prior.workDate),
            month: periodMonth(fromDbDate(prior.workDate), settings.wageClosingDay, history),
          }
        : null,
      records: periodDays(row),
      terms: row.terms,
      individual: row.individual,
      recordsAttendance: row.recordsAttendance,
      ...result,
      version,
    };
  });
  return { month, ...payment, employees };
}

function periodDays(row: MonthRow) {
  return row.days.filter((d) => d.workDate >= row.period.start && d.workDate <= row.period.end);
}

export async function loadOwnAttendance(
  db: Db,
  input: { actor: Actor; month?: YearMonth; employeeId: string; today: CalendarDate },
) {
  await authorize(db, input.actor, "self", input.employeeId);
  const settings = await settingsOf(db);
  const current = monthOfWorkDate(input.today, settings.wageClosingDay);
  const month = input.month && input.month <= current ? parseYearMonth(input.month) : current;
  const [row] = await workMonths(db, settings, [month], [input.employeeId], true);
  if (!row) throw new SettingsError("従業員を確認してください");
  const absences = row.closing
    ? new Map<string, InsuranceAbsence[]>()
    : await absencesByEmployee(db, [input.employeeId]);
  const days = row.closing
    ? (row.closing.days as ReturnType<typeof calculate>["days"])
    : calculate(row, absences.get(input.employeeId) ?? [], null).days;
  return {
    month,
    period: row.period,
    terms: row.terms,
    records: periodDays(row),
    days,
    closed: !!row.closing,
  };
}

export async function previewAttendanceClosing(
  db: Db,
  { month, actor, employeeId }: Query & { employeeId?: string },
) {
  await authorize(db, actor, "company_read");
  return attendanceClosingRows(db, month, employeeId);
}

export function attendanceClosingRows(db: Db, month: YearMonth, employeeId?: string) {
  return preview(db, parseYearMonth(month), employeeId ? [employeeId] : undefined);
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
    replacements?: string[];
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
      if (
        row.applied &&
        row.imported &&
        (!input.replaceImported || (input.replacements && !input.replacements.includes(row.id)))
      )
        reasons.push("取込済みの勤怠があります。置き換えを確認してください");
      return reasons.length ? [`${row.name} ${reasons.join("、")}`] : [];
    });
    if (errors.length) throw new SettingsError(errors.join("。"));
    for (const {
      id: employeeId,
      period,
      applied,
      summary,
      days,
      nextDayType,
      terms,
    } of employees) {
      const data = {
        startsOn: toDbDate(period.start),
        endsOn: toDbDate(period.end),
        payMonth,
        applied,
        nextDayType,
        overtimeExempt: terms.overtimeExempt,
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
    if (paid) {
      const { payroll } = await getCompanyFeatures(tx);
      throw new SettingsError(
        payroll
          ? "支給が確定しているため締めを解除できません"
          : "集計が確定しているため締めを解除できません",
      );
    }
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
  await authorize(db, input.actor, "company_read");
  const month = parseYearMonth(input.month);
  const settings = await settingsOf(db);
  return (await overtimeByMonth(db, settings, [month])).limits.get(month) ?? [];
}

async function overtimeByMonth(db: Db, settings: Required<WorkSettings>, targets: YearMonth[]) {
  const month = targets.at(-1)!;
  const start = overtimeYearStart(targets[0]!, settings.overtimeStartMonth);
  const first = shiftYearMonth(targets[0]!, -5);
  const months: YearMonth[] = [];
  for (let m = first < start ? first : start; m <= month; m = shiftYearMonth(m, 1)) months.push(m);
  const rows = await workMonths(db, settings, months, undefined, true, true);
  const histories = new Map<
    string,
    { month: YearMonth; overtimeMinutes: number; holidayMinutes: number }[]
  >();
  for (const row of rows) {
    if (row.terms.overtimeExempt) continue;
    const today = todayInJapan(row.now);
    const period = { ...row.period, end: row.period.end > today ? today : row.period.end };
    const { overtimeMinutes, holidayMinutes } = row.closing
      ? (row.closing.summary as ReturnType<typeof calculate>["summary"])
      : calculate({ ...row, period }, [], null, true).summary;
    const history = histories.get(row.employeeId) ?? [];
    history.push({ month: row.month, overtimeMinutes, holidayMinutes });
    histories.set(row.employeeId, history);
  }
  const limits = new Map(
    targets.map((month) => {
      const start = overtimeYearStart(month, settings.overtimeStartMonth);
      const results = rows
        .filter((row) => row.month === month && !row.terms.overtimeExempt)
        .map(({ employeeId, name }) => {
          const history = histories.get(employeeId)!;
          const year = history.filter((r) => r.month >= start && r.month <= month);
          const combined = (r: (typeof history)[number]) => r.overtimeMinutes + r.holidayMinutes;
          const current = history.find((r) => r.month === month)!;
          return {
            employeeId,
            name,
            limits: overtimeLimits(month, history, settings),
            overtimeMinutes: current.overtimeMinutes,
            combinedMinutes: combined(current),
            averageMinutes:
              history
                .filter((r) => r.month >= shiftYearMonth(month, -5) && r.month <= month)
                .reduce((sum, r) => sum + combined(r), 0) / 6,
            yearlyMinutes: year.reduce((sum, r) => sum + r.overtimeMinutes, 0),
            monthsOver45: year.filter((r) => r.overtimeMinutes > 2700).length,
          };
        });
      return [month, results] as const;
    }),
  );
  return { rows, limits };
}

export async function payrollClosings(db: Db, payMonth: YearMonth) {
  const rows = await db.attendanceClosing.findMany({
    where: { payMonth, reopenedAt: null, employee: { payrollReady: true } },
    orderBy: [{ endsOn: "desc" }, { employeeId: "asc" }],
    select: { employeeId: true, month: true, startsOn: true, endsOn: true, applied: true },
  });
  return rows.map(({ startsOn, endsOn, month, ...row }) => ({
    ...row,
    month: parseYearMonth(month),
    start: fromDbDate(startsOn),
    end: fromDbDate(endsOn),
  }));
}

export async function payrollAttendanceStatus(
  db: Db,
  payMonth: YearMonth,
  employeeIds: string[],
  includeUnclosed = true,
) {
  const settings = await settingsOf(db);
  const closings = await payrollClosings(db, payMonth);
  const month =
    closings[0]?.month ??
    shiftYearMonth(payMonth, -(await payMonthFor(db, payMonth, settings)).offset);
  const applied = new Set(closings.filter((c) => c.applied).map((c) => c.employeeId));
  const [rows, sources] = await Promise.all([
    includeUnclosed ? workMonths(db, settings, [month]) : [],
    db.attendanceSummary.findMany({
      where: { payMonth, employeeId: { in: employeeIds } },
      select: { employeeId: true, source: true },
    }),
  ]);
  return {
    month,
    unclosed: rows
      .filter((r) => !r.closing && !applied.has(r.employeeId) && employeeIds.includes(r.employeeId))
      .map((r) => r.employeeId),
    sources,
    periods: closings.filter((c) => c.applied && employeeIds.includes(c.employeeId)),
  };
}

export async function attendanceActions(db: Db, today: CalendarDate) {
  const settings = await settingsOf(db);
  const current = monthOfWorkDate(today, settings.wageClosingDay);
  const previous = shiftYearMonth(current, -1);
  const [records, closings] = await Promise.all([
    // Only the days no closing covers: this runs whenever the 要対応 count is shown.
    db.$queryRaw<{ employeeId: string; workDate: Date }[]>`
      SELECT d.employee_id AS "employeeId", d.work_date AS "workDate"
      FROM attendance_day d
      WHERE d.work_date < ${toDbDate(today)}::date AND NOT EXISTS (
        SELECT 1 FROM attendance_closing c
        WHERE c.employee_id = d.employee_id AND c.reopened_at IS NULL
          AND d.work_date BETWEEN c.starts_on AND c.ends_on)`,
    db.attendanceClosing.findMany({
      where: { reopenedAt: null },
      select: { employeeId: true, month: true, startsOn: true, endsOn: true },
    }),
  ]);
  const counts = new Map<YearMonth, Map<string, CalendarDate>>();
  const byEmployee = new Map<string, typeof closings>();
  for (const closing of closings) {
    const history = byEmployee.get(closing.employeeId) ?? [];
    history.push(closing);
    byEmployee.set(closing.employeeId, history);
  }
  for (const record of records) {
    const date = fromDbDate(record.workDate);
    const history = byEmployee.get(record.employeeId) ?? [];
    const month = periodMonth(date, settings.wageClosingDay, history);
    const { end } = periodFor(month, settings.wageClosingDay, history);
    if (end >= today) continue;
    const people = counts.get(month) ?? new Map<string, CalendarDate>();
    people.set(record.employeeId, end);
    counts.set(month, people);
  }
  const targets = [...new Set([previous, current, ...counts.keys()])].sort();
  const { rows, limits } = await overtimeByMonth(db, settings, [previous, current]);
  return targets.map((month) => {
    const period = workPeriod(month, settings.wageClosingDay);
    if (month < previous) {
      const people = counts.get(month)!;
      return {
        month,
        date: [...people.values()].sort()[0]!,
        open: people.size,
        warnings: 0,
        over: false,
      };
    }
    const inMonth = rows.filter((r) => r.month === month);
    // The month before the company began to record is not waiting to be closed.
    const started =
      [...counts.keys()].some((m) => m <= month) || closings.some((c) => c.month <= month);
    const open = started ? inMonth.filter((r) => !r.closing && r.period.end < today) : [];
    const warnings = limits.get(month)!.filter((r) => r.limits.length);
    return {
      month,
      date: open[0]?.period.end ?? period.end,
      open: open.length,
      warnings: warnings.length,
      over: warnings.some((r) => r.limits.some((l) => l.state === "over")),
    };
  });
}

type AttendanceDay = MonthRow["days"][number];
type Detail = ReturnType<typeof calculate>["days"][number];
export function monthSummary(
  row: { days: AttendanceDay[]; details?: Detail[] },
  today: CalendarDate,
) {
  const days = row.days.filter((day) => day.workDate <= today).reverse();
  const summary = { days, attendance: 0, missing: 0, check: 0, pending: 0 };
  for (const day of days) {
    const carry =
      day.type === "workday" &&
      !day.day.start &&
      row.details?.some((d) => d.date === day.workDate && d.workedMinutes > 0);
    if (day.day.start || carry) summary.attendance++;
    if (!carry && day.scheduled && !day.source && day.workDate < today) summary.missing++;
    const checking = day.problems.some(
      (problem) =>
        day.workDate < today ||
        (problem !== "missing_clock_out" && problem !== "missing_break_end"),
    );
    if (
      checking ||
      (!carry &&
        day.source &&
        !day.day.start &&
        !day.day.leave &&
        !day.day.leaveMinutes &&
        day.scheduled)
    )
      summary.check++;
    if (day.corrections.some((item) => item.status === "pending")) summary.pending++;
  }
  return summary;
}

export function totals(days: Detail[]) {
  return days.reduce(
    (sum, d) => ({
      workedMinutes: sum.workedMinutes + d.workedMinutes,
      withinMinutes: sum.withinMinutes + d.withinMinutes,
      overtimeMinutes: sum.overtimeMinutes + d.overtimeMinutes,
      holidayMinutes: sum.holidayMinutes + d.holidayMinutes,
      nightMinutes: sum.nightMinutes + d.nightMinutes,
      latenessMinutes: sum.latenessMinutes + d.latenessMinutes,
    }),
    {
      workedMinutes: 0,
      withinMinutes: 0,
      overtimeMinutes: 0,
      holidayMinutes: 0,
      nightMinutes: 0,
      latenessMinutes: 0,
    },
  );
}
