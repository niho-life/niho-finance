import { addDays, type CalendarDate } from "@niho-finance/ledger";
import {
  paidDays,
  leaveDayMinutes,
  applyPunch,
  attendanceLeaves,
  attendanceDayTypes,
  type AttendanceDayType,
  shiftYearMonth,
  weekBeginning,
  dayProblems,
  isScheduledDay,
  monthOfWorkDate,
  nextPunches,
  punchState,
  workDateOf,
  workPeriod,
  workedMinutes,
  type DayProblem,
  type PunchKind,
  type Workday,
  type YearMonth,
} from "@niho-finance/payroll";
import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import {
  startReview,
  recordReview,
  finishReview,
  pendingReview,
  type ReviewInput,
} from "./attendance-review";

import type { ExpenseReportActor } from "./actor-types";
import { assertLeaveAvailable, leaveCompany, leaveLimit, leaveRecords } from "./paid-leave-records";
import { newId } from "./ids";

import type { AttendanceDay, AttendanceDaySource } from "./prisma";
import { requiredText } from "./schema-fields";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

type Actor = ExpenseReportActor;
const forbidden = () => new SettingsError("この勤怠を扱う権限がありません");
const stale = () => new SettingsError("勤務が変わりました。画面を読み込み直してください");

async function user(db: Db, id: string) {
  const row = await db.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      role: true,
      isActive: true,
      employeeId: true,
      employee: { select: { leftOn: true } },
    },
  });
  // 退職後に失うのは従業員としての利用だけ。管理者・経理の権限は従業員の台帳に左右されない。
  const left =
    row?.role === "employee" &&
    !!row.employee?.leftOn &&
    row.employee.leftOn < toDbDate(todayInJapan());
  if (!row?.isActive || row.role === "viewer" || left) throw forbidden();
  return row;
}

export async function authorize(
  db: Db,
  actor: Actor,
  scope: "company" | "company_read" | "self" | "review",
  employeeId?: string,
) {
  // 初回の管理者は最初の書き込みで登録される。
  if (scope === "company_read" && actor.role === "owner" && !actor.id && !(await db.user.count()))
    return;
  const row = await user(db, actor.id);
  if (row.email !== actor.email || row.role !== actor.role) throw forbidden();
  if (
    (scope === "company" || scope === "company_read") &&
    row.role !== "owner" &&
    row.role !== "accountant"
  )
    throw forbidden();
  if (scope === "self" && (!row.employeeId || row.employeeId !== employeeId)) throw forbidden();
}

export const employeeSelect = {
  id: true,
  name: true,
  kind: true,
  payrollReady: true,
  payType: true,
  hiredOn: true,
  leftOn: true,
  isActive: true,
  workTerms: true,
} as const;

export async function lockEmployee(tx: Tx, employeeId: string) {
  await tx.$queryRaw`SELECT id FROM employee WHERE id = ${employeeId} FOR UPDATE`;
  return tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: employeeSelect });
}

type Employee = Awaited<ReturnType<typeof lockEmployee>>;
export function records(employee: Employee) {
  return employee.workTerms?.recordsAttendance ?? employee.kind === "employee";
}

export function employedOn(employee: Employee, date: CalendarDate) {
  const day = toDbDate(date);
  return (
    (employee.isActive || employee.leftOn !== null) &&
    (!employee.hiredOn || day >= employee.hiredOn) &&
    (!employee.leftOn || day <= employee.leftOn)
  );
}

export async function recordsAttendanceToday(db: Db, employeeId: string) {
  const employee = await db.employee.findUnique({
    where: { id: employeeId },
    select: employeeSelect,
  });
  return !!employee && records(employee) && employedOn(employee, todayInJapan());
}

export function scheduledType(
  date: CalendarDate,
  terms: ReturnType<typeof effectiveTerms>,
  holidays: CalendarDate[],
) {
  return new Date(date).getUTCDay() === terms.legalHoliday
    ? "legal_holiday"
    : isScheduledDay(date, terms, holidays)
      ? "workday"
      : "day_off";
}

async function checkPaidDay(
  db: Db,
  employee: Employee,
  date: CalendarDate,
  override?: AttendanceDayType | null,
) {
  const workDate = toDbDate(date);
  const [settings, holiday, change, prior] = await Promise.all([
    settingsOf(db),
    db.companyHoliday.findFirst({ where: { date: workDate, isActive: true } }),
    override === undefined
      ? db.attendanceDayOverride.findUnique({
          where: { employeeId_workDate: { employeeId: employee.id, workDate } },
        })
      : null,
    db.attendanceClosing.findFirst({
      where: { employeeId: employee.id, endsOn: toDbDate(addDays(date, -1)), reopenedAt: null },
    }),
  ]);
  const type =
    prior?.nextDayType ??
    change?.type ??
    override ??
    scheduledType(date, effectiveTerms(settings, employee.workTerms), holiday ? [date] : []);
  if (type !== "workday") throw new SettingsError("有給休暇は労働日に登録してください");
}

function checkDate(employee: Employee, date: CalendarDate) {
  if (!records(employee) || !employedOn(employee, date)) {
    throw new SettingsError("この日は勤怠の記録対象外です");
  }
}

export async function assertMonthOpen(tx: Tx, employeeId: string, workDate: CalendarDate) {
  const date = toDbDate(workDate);
  if (
    await tx.attendanceClosing.findFirst({
      where: { employeeId, reopenedAt: null, startsOn: { lte: date }, endsOn: { gte: date } },
      select: { month: true },
    })
  )
    throw new SettingsError("締めた勤怠は変更できません");
}

export function setDayTypes(
  db: Db,
  input: {
    employeeId: string;
    days: readonly { workDate: CalendarDate; type: AttendanceDayType | null }[];
  },
  actor: Actor,
) {
  return runInTransaction(db, async (tx) => {
    await authorize(tx, actor, "company");
    await applyDayTypes(tx, input, actor);
  });
}

export async function applyDayTypes(
  tx: Tx,
  input: Parameters<typeof setDayTypes>[1],
  actor: Actor,
  swapId?: string,
) {
  const { employeeId } = input;
  const employee = await lockEmployee(tx, employeeId);
  const days = z
    .array(
      z.object({
        workDate: z.iso.date().transform((date) => date as CalendarDate),
        type: z.enum(attendanceDayTypes).nullable(),
      }),
    )
    .min(1)
    .parse(input.days);
  if (new Set(days.map((row) => row.workDate)).size !== days.length)
    throw new SettingsError("同じ日付の区分が重複しています");
  const before = await tx.attendanceDayOverride.findMany({
    where: { employeeId, workDate: { in: days.map((row) => toDbDate(row.workDate)) } },
    select: { workDate: true, type: true },
  });
  // Saving the hours of a day sends its type along, changed or not.
  const changed = days.filter(
    ({ workDate, type }) =>
      (before.find((row) => fromDbDate(row.workDate) === workDate)?.type ?? null) !== type,
  );
  if (!changed.length) return;
  const company = await tx.company.findFirst({ select: { paidLeaveEnabled: true } });
  const boundaries = await tx.attendanceClosing.findMany({
    where: {
      employeeId,
      reopenedAt: null,
      nextDayType: { not: null },
      endsOn: { in: changed.map(({ workDate }) => toDbDate(addDays(workDate, -1))) },
    },
    select: { endsOn: true, nextDayType: true },
  });
  for (const { workDate, type } of changed) {
    const prior = boundaries.find((c) => addDays(fromDbDate(c.endsOn), 1) === workDate);
    if (prior && prior.nextDayType !== type)
      throw new SettingsError(
        "前の月の締めに、この日へ続く勤務があります。締めを解除してから変更してください",
      );
    await assertMonthOpen(tx, employeeId, workDate);
    if (
      await tx.leaveRequest.findFirst({
        where: {
          employeeId,
          dates: { has: toDbDate(workDate) },
          cancelOf: null,
          status: { in: ["pending", "approved"] },
          ...(swapId ? { id: { not: swapId } } : {}),
        },
      })
    )
      throw new SettingsError("休暇申請を確認してください");
    const day = await getDay(tx, employeeId, workDate);
    if (
      company?.paidLeaveEnabled &&
      (paidDays(day?.leave ?? null) ||
        day?.leaveMinutes ||
        day?.specialLeaveTypeId ||
        day?.leave === "compensatory_leave")
    )
      await checkPaidDay(tx, employee, workDate, type);
  }
  for (const { workDate, type } of changed) {
    const key = { employeeId, workDate: toDbDate(workDate) };
    const data = { type, updatedBy: actor.id };
    await tx.attendanceDayOverride.upsert({
      where: { employeeId_workDate: key },
      create: { ...key, ...data },
      update: data,
    });
  }
  await appendAuditLog(tx, {
    actor: actor.email,
    entity: "attendance_day_override",
    entityId: employeeId,
    action: "attendance_day_override.update",
    before,
    after: changed,
  });
}

const weekday = z.number().int().min(0).max(6);
const weekdays = z
  .array(weekday)
  .max(7)
  .transform((days) => [...new Set(days)].sort());
const minutes = z.number().int().min(0).max(1440);
const weeklyLimit = z.union([z.literal(2400), z.literal(2640)]);
const settingsSchema = z.object({
  wageClosingDay: z.union([z.number().int().min(1).max(28), z.literal(31)]),
  workStartMinutes: minutes,
  workEndMinutes: minutes,
  breakMinutes: minutes,
  weekdays,
  legalHoliday: weekday,
  weekStart: weekday,
  publicHolidaysOff: z.boolean(),
  weeklyLimitMinutes: weeklyLimit.optional(),
  attendancePayMonthOffset: z.number().int().min(0).max(2).nullable().optional(),
  overtimeStartMonth: z.number().int().min(1).max(12).optional(),
  overtimeSpecialClause: z.boolean().optional(),
  overtimeMonthlyLimitMinutes: z.number().int().min(1).max(5999).optional(),
  overtimeYearlyLimitMinutes: z.number().int().min(1).max(43200).optional(),
});
export type WorkSettings = z.input<typeof settingsSchema>;
const defaults: Required<WorkSettings> = {
  weeklyLimitMinutes: 2400,
  attendancePayMonthOffset: null,
  overtimeStartMonth: 4,
  overtimeSpecialClause: false,
  overtimeMonthlyLimitMinutes: 2700,
  overtimeYearlyLimitMinutes: 21600,
  wageClosingDay: 31,
  workStartMinutes: 540,
  workEndMinutes: 1080,
  breakMinutes: 60,
  weekdays: [1, 2, 3, 4, 5],
  legalHoliday: 0,
  weekStart: 0,
  publicHolidaysOff: true,
};

const termsSchema = z.object({
  startMinutes: minutes.nullable(),
  endMinutes: minutes.nullable(),
  breakMinutes: minutes.nullable(),
  weekdays,
  recordsAttendance: z.boolean(),
  overtimeExempt: z.boolean().optional(),
});
export type EmployeeTerms = z.input<typeof termsSchema>;

export function effectiveTerms(settings: WorkSettings, terms: EmployeeTerms | null) {
  const startMinutes = terms?.startMinutes ?? settings.workStartMinutes;
  const endMinutes = terms?.endMinutes ?? settings.workEndMinutes;
  const breakMinutes = terms?.breakMinutes ?? settings.breakMinutes;
  const days = terms?.weekdays.length ? terms.weekdays : settings.weekdays;
  return {
    ...settings,
    startMinutes,
    endMinutes,
    breakMinutes,
    weekdays: days,
    overtimeExempt: terms?.overtimeExempt ?? false,
  };
}

function checkTerms(settings: WorkSettings, terms: EmployeeTerms | null) {
  const { startMinutes, endMinutes, breakMinutes, weekdays } = effectiveTerms(settings, terms);
  if (!weekdays.length || endMinutes - startMinutes <= breakMinutes)
    throw new SettingsError("所定労働日と始業・終業・休憩の時間を確認してください");
}

export async function settingsOf(db: Db): Promise<Required<WorkSettings>> {
  const row = await db.payrollSettings.findUnique({
    where: { id: 1 },
    select: {
      wageClosingDay: true,
      workStartMinutes: true,
      workEndMinutes: true,
      breakMinutes: true,
      weekdays: true,
      legalHoliday: true,
      weekStart: true,
      publicHolidaysOff: true,
      weeklyLimitMinutes: true,
      attendancePayMonthOffset: true,
      overtimeStartMonth: true,
      overtimeSpecialClause: true,
      overtimeMonthlyLimitMinutes: true,
      overtimeYearlyLimitMinutes: true,
    },
  });
  return row ? { ...row, weeklyLimitMinutes: weeklyLimit.parse(row.weeklyLimitMinutes) } : defaults;
}

export async function getWorkSettings(db: Db, actor: Actor) {
  await authorize(db, actor, "company_read");
  return settingsOf(db);
}

export async function listCompanyHolidays(db: Db, actor: Actor) {
  await authorize(db, actor, "company_read");
  const holidays = await db.companyHoliday.findMany({
    where: { isActive: true },
    select: { date: true, name: true },
    orderBy: { date: "asc" },
  });
  return holidays.map((item) => ({ date: fromDbDate(item.date), name: item.name }));
}

export function saveWorkSettings(db: Db, input: WorkSettings, actor: Actor) {
  return runInTransaction(db, async (tx) => {
    await authorize(tx, actor, "company");
    await lockSettings(tx, "payroll");
    const before = await settingsOf(tx);
    const after = { ...before, ...settingsSchema.parse(input) };
    if (
      !after.overtimeSpecialClause &&
      (after.overtimeMonthlyLimitMinutes > 2700 || after.overtimeYearlyLimitMinutes > 21600)
    )
      throw new SettingsError("特別条項がない場合は月 45 時間・年 360 時間以内にしてください");
    checkTerms(after, null);
    for (const terms of await tx.employeeWorkTerms.findMany()) checkTerms(after, terms);
    await tx.payrollSettings.upsert({
      where: { id: 1 },
      create: { id: 1, ...after },
      update: after,
    });
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "work_settings",
      action: "work_settings.update",
      before,
      after,
    });
    return after;
  });
}

export function individualHours(terms: EmployeeTerms | null) {
  return Boolean(
    terms &&
    (terms.startMinutes !== null ||
      terms.endMinutes !== null ||
      terms.breakMinutes !== null ||
      terms.weekdays.length),
  );
}

export function saveEmployeeWorkTerms(
  db: Db,
  employeeId: string,
  input: EmployeeTerms,
  actor: Actor,
  leaveOnly = false,
) {
  return runInTransaction(db, async (tx) => {
    await authorize(tx, actor, "company");
    if (leaveOnly) {
      await lockSettings(tx, "company");
      if ((await leaveCompany(tx)).attendanceEnabled)
        throw new SettingsError("勤怠の設定を使用してください");
    }
    await lockSettings(tx, "payroll");
    const employee = await lockEmployee(tx, employeeId);
    if (leaveOnly && employee.kind !== "employee")
      throw new SettingsError("従業員を確認してください");
    const after = {
      overtimeExempt: employee.workTerms?.overtimeExempt ?? false,
      ...termsSchema.parse(input),
      ...(leaveOnly
        ? {
            recordsAttendance: records(employee),
            overtimeExempt: employee.workTerms?.overtimeExempt ?? false,
          }
        : {}),
    };
    checkTerms(await settingsOf(tx), after);
    await tx.employeeWorkTerms.upsert({
      where: { employeeId },
      create: { employeeId, ...after },
      update: after,
    });
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "employee_work_terms",
      entityId: employeeId,
      action: "employee_work_terms.update",
      before: employee.workTerms,
      after,
    });
    return after;
  });
}

export function saveCompanyHolidays(
  db: Db,
  holidays: readonly { date: CalendarDate; name: string }[],
  actor: Actor,
) {
  return runInTransaction(db, async (tx) => {
    await authorize(tx, actor, "company");
    await lockSettings(tx, "payroll");
    const after = holidays.map((item) => ({
      date: toDbDate(item.date),
      name: requiredText("休日名").parse(item.name),
    }));
    if (new Set(after.map((item) => item.date.getTime())).size !== after.length)
      throw new SettingsError("同じ日付の休日が重複しています");
    const before = await tx.companyHoliday.findMany({
      where: { isActive: true },
      orderBy: { date: "asc" },
    });
    await tx.companyHoliday.updateMany({
      where: { isActive: true, date: { notIn: after.map((item) => item.date) } },
      data: { isActive: false },
    });
    for (const item of after) {
      await tx.companyHoliday.upsert({
        where: { date: item.date },
        create: item,
        update: { name: item.name, isActive: true },
      });
    }
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "company_holiday",
      action: "company_holiday.update",
      before,
      after,
    });
  });
}

const timestamp = z.iso
  .datetime({ offset: true })
  .transform((time) => new Date(time).toISOString());
const workdaySchema = z.object({
  leaveMinutes: z.number().int().positive().multipleOf(60).optional(),
  leaveDayMinutes: z.number().int().positive().multipleOf(60).optional(),
  specialLeavePaid: z.boolean().optional(),
  specialLeaveTypeId: z.string().optional(),
  leave: z.enum(attendanceLeaves).nullable().optional(),
  start: timestamp.nullable(),
  end: timestamp.nullable(),
  breaks: z.array(z.object({ start: timestamp, end: timestamp.nullable() })),
});

export function valueOf(row: AttendanceDay | null): Workday {
  return {
    ...(row?.leaveMinutes
      ? { leaveMinutes: row.leaveMinutes, leaveDayMinutes: row.leaveDayMinutes! }
      : {}),
    ...(row?.specialLeaveTypeId
      ? { specialLeaveTypeId: row.specialLeaveTypeId, specialLeavePaid: row.specialLeavePaid! }
      : {}),
    ...(row?.leave ? { leave: row.leave } : {}),
    start: row?.startAt?.toISOString() ?? null,
    end: row?.endAt?.toISOString() ?? null,
    breaks: workdaySchema.shape.breaks.parse(row?.breaks ?? []),
  };
}

export function getDay(db: Db, employeeId: string, workDate: CalendarDate) {
  return db.attendanceDay.findUnique({
    where: { employeeId_workDate: { employeeId, workDate: toDbDate(workDate) } },
  });
}

export async function writeDay(
  tx: Tx,
  employeeId: string,
  workDate: CalendarDate,
  day: Workday,
  source: AttendanceDaySource,
  actor: Actor | { integrationId: string },
) {
  const key = { employeeId, workDate: toDbDate(workDate) };
  const data = {
    leave: day.leave ?? null,
    leaveMinutes: day.leaveMinutes ?? 0,
    leaveDayMinutes: day.leaveDayMinutes ?? null,
    specialLeavePaid: day.specialLeavePaid ?? null,
    specialLeaveTypeId: day.specialLeaveTypeId ?? null,
    ...(day.leave !== "absence" ? { attendanceCredit: null } : {}),
    startAt: day.start ? new Date(day.start) : null,
    endAt: day.end ? new Date(day.end) : null,
    breaks: day.breaks,
    source,
    updatedBy: "id" in actor ? actor.id : null,
    integrationId: "integrationId" in actor ? actor.integrationId : null,
  };
  const row = await tx.attendanceDay.upsert({
    where: { employeeId_workDate: key },
    create: { ...key, ...data },
    update: { ...data, revision: { increment: 1 } },
  });
  return { employeeId, workDate, day, source, revision: row.revision };
}

/** `working`: 今日の勤務中。退勤と最後の休憩の終わりは空のまま保存できる。 */
export async function validateDay(
  db: Db,
  employeeId: string,
  workDate: CalendarDate,
  input: Workday,
  working = false,
) {
  const day = workdaySchema.parse(input);
  const now = new Date();
  const allowed: DayProblem[] = ["insufficient_break"];
  if (working && !day.end) allowed.push("missing_clock_out", "missing_break_end");
  if (
    (workDate > todayInJapan(now) &&
      (!(
        paidDays(day.leave ?? null) ||
        day.leaveMinutes ||
        day.specialLeaveTypeId ||
        day.leave === "compensatory_leave"
      ) ||
        day.start ||
        day.end ||
        day.breaks.length)) ||
    (day.start && todayInJapan(new Date(day.start)) !== workDate) ||
    dayProblems(day, { now }).some((problem) => !allowed.includes(problem))
  )
    throw new SettingsError("勤務日・始業・終業・休憩の時刻を確認してください");
  if (day.start) {
    const overlap = await db.attendanceDay.findFirst({
      where: {
        employeeId,
        workDate: { not: toDbDate(workDate) },
        startAt: { lt: day.end ? new Date(day.end) : now },
        // 退勤を忘れた日は終わりが分からないため、出勤の時刻だけを照合する。
        OR: [
          { endAt: null, startAt: { gte: new Date(day.start) } },
          { endAt: { gt: new Date(day.start) } },
        ],
      },
      select: { workDate: true },
    });
    if (overlap) throw new SettingsError("別の勤務日と時間が重なっています");
  }
  return day;
}

const resultSchema = z.object({
  employeeId: z.string(),
  workDate: z.iso.date().transform((date) => date as CalendarDate),
  day: workdaySchema,
  source: z.literal("punch"),
  revision: z.number().int(),
  id: z.string(),
  punchedAt: timestamp,
  kind: z.enum(["clock_in", "break_start", "break_end", "clock_out"]),
});

async function clockDay(db: Db, employeeId: string, now: Date, kind?: PunchKind) {
  const today = todayInJapan(now);
  const yesterday = addDays(today, -1);
  const days = await db.attendanceDay.findMany({
    where: { employeeId, workDate: { in: [toDbDate(today), toDbDate(yesterday)] } },
  });
  const current = days.find((row) => fromDbDate(row.workDate) === today) ?? null;
  const previous = days.find((row) => fromDbDate(row.workDate) === yesterday) ?? null;
  const todayValue = valueOf(current);
  const prior = valueOf(previous);
  const workDate = workDateOf(now, { ...prior, workDate: yesterday }, todayValue, kind);
  const previousOpen = workDate === yesterday;
  return { workDate, day: previousOpen ? prior : todayValue, previousOpen };
}

export async function loadPunchClock(
  db: Db,
  input: { employeeId: string; now: Date; actor: Actor },
) {
  const { employeeId, now, actor } = input;
  await authorize(db, actor, "self", employeeId);
  const employee = await db.employee.findUniqueOrThrow({
    where: { id: employeeId },
    select: employeeSelect,
  });
  const clock = await clockDay(db, employeeId, now);
  const state = punchState(clock.day);
  const recordsAttendance = records(employee) && employedOn(employee, todayInJapan(now));
  const next = recordsAttendance ? [...nextPunches(state)] : [];
  if (recordsAttendance && clock.previousOpen) next.push("clock_in");
  return { ...clock, state, next, recordsAttendance };
}

export function punch(
  db: Db,
  input: { employeeId: string; kind: PunchKind; now: Date; actor: Actor },
) {
  return runInTransaction(db, async (tx) => {
    await authorize(tx, input.actor, "self", input.employeeId);
    return recordPunch(tx, input);
  });
}

export function devicePunch(
  tx: Tx,
  input: {
    employeeId: string;
    kind: PunchKind;
    now: Date;
    actor: { integrationId: string; receivedAt: Date; actor: string };
  },
) {
  const age = input.actor.receivedAt.getTime() - input.now.getTime();
  if (age < -60_000 || age > 3 * 86_400_000)
    throw new SettingsError("打刻時刻は受信の3日前から1分後までにしてください");
  return recordPunch(tx, input);
}

async function recordPunch(
  tx: Tx,
  input: {
    employeeId: string;
    kind: PunchKind;
    now: Date;
    actor: Actor | { integrationId: string; receivedAt: Date; actor: string };
  },
) {
  const { employeeId, kind, now, actor } = input;
  const device = "integrationId" in actor ? actor : null;
  const employee = await lockEmployee(tx, employeeId);
  const today = todayInJapan(now);
  checkDate(employee, today);
  if (device) {
    if (!employee.isActive) throw new SettingsError("この日は勤怠の記録対象外です");
    checkDate(employee, todayInJapan(device.receivedAt));
  }
  const last = await tx.attendancePunch.findFirst({
    where: { employeeId },
    orderBy: [{ punchedAt: "desc" }, { id: "desc" }],
    select: { kind: true, punchedAt: true, result: true },
  });
  if (last) {
    const elapsed = now.getTime() - last.punchedAt.getTime();
    if (elapsed < 0) throw new SettingsError("前の打刻より早い時刻です");
    if (last.kind === kind && elapsed <= 60_000) {
      const result = resultSchema.parse(last.result);
      await assertMonthOpen(tx, employeeId, result.workDate);
      if (device) await assertNoLaterStart(tx, employeeId, result.workDate);
      return result;
    }
  }
  const { workDate, day: before } = await clockDay(tx, employeeId, now, kind);
  await assertMonthOpen(tx, employeeId, workDate);
  if (device) await assertNoLaterStart(tx, employeeId, workDate);
  let day;
  try {
    day = applyPunch(before, kind, now);
  } catch (error) {
    if (device && error instanceof RangeError) throw new SettingsError(error.message);
    throw error;
  }
  if (dayProblems(day, { now }).includes("over_24_hours"))
    throw new SettingsError("出勤から24時間を超えています。修正を申請してください");
  const saved = await writeDay(tx, employeeId, workDate, day, "punch", actor);
  const result = {
    ...saved,
    source: "punch" as const,
    id: newId(),
    kind,
    punchedAt: now.toISOString(),
  };
  await tx.attendancePunch.create({
    data: {
      id: result.id,
      employeeId,
      kind,
      punchedAt: now,
      workDate: toDbDate(workDate),
      ...("integrationId" in actor
        ? { integrationId: actor.integrationId, receivedAt: actor.receivedAt }
        : { createdBy: actor.id }),
      result: toAuditJson(result),
    },
  });
  await appendAuditLog(tx, {
    actor: "integrationId" in actor ? actor.actor : actor.email,
    entity: "attendance_punch",
    entityId: result.id,
    action: "attendance_punch.create",
    before,
    after: result,
  });
  return result;
}

async function assertNoLaterStart(tx: Tx, employeeId: string, workDate: CalendarDate) {
  const later = await tx.attendanceDay.findFirst({
    where: { employeeId, workDate: { gt: toDbDate(workDate) }, startAt: { not: null } },
    select: { workDate: true },
  });
  if (later) throw new SettingsError("後の勤務日に出勤の記録があります");
}

interface DayInput {
  employeeId: string;
  workDate: CalendarDate;
  after: Workday;
  reason: string;
  actor: Actor;
  expectedRevision: number;
  /** The caller has already confirmed the shortage (前借り). */
  allowAdvance?: boolean;
}

async function assertLeaveChange(
  tx: Tx,
  employeeId: string,
  workDate: CalendarDate,
  current: AttendanceDay | null,
  after: Workday,
) {
  const sameHours =
    (current?.leaveMinutes ?? 0) === (after.leaveMinutes ?? 0) &&
    (current?.leaveDayMinutes ?? null) === (after.leaveDayMinutes ?? null);
  if (
    !sameHours ||
    after.specialLeaveTypeId !== undefined ||
    after.specialLeavePaid !== undefined ||
    (after.leaveMinutes && after.leave)
  )
    throw new SettingsError("休暇申請を確認してください");
  const sameLeave = (current?.leave ?? null) === (after.leave ?? null);
  if (sameLeave && !current?.specialLeaveTypeId && (!current?.endAt || after.end)) return;
  if (
    await tx.leaveRequest.findFirst({
      where: {
        employeeId,
        dates: { has: toDbDate(workDate) },
        cancelOf: null,
        status: { in: ["pending", "approved"] },
        ...(sameLeave && !current?.specialLeaveTypeId
          ? { kind: "compensatory", workOn: toDbDate(workDate) }
          : {}),
      },
    })
  )
    throw new SettingsError("休暇申請を確認してください");
  if (after.leave === "special_leave" || after.leave === "compensatory_leave") {
    if ((await tx.company.findFirst({ select: { paidLeaveEnabled: true } }))?.paidLeaveEnabled)
      throw new SettingsError("休暇申請から登録してください");
  }
}

async function prepareChange(tx: Tx, input: DayInput, scope: "company" | "self") {
  const { employeeId, workDate, actor } = input;
  await authorize(tx, actor, scope, employeeId);
  const employee = await lockEmployee(tx, employeeId);
  const onlyLeave =
    scope === "company" &&
    paidDays(input.after.leave ?? null) &&
    !input.after.start &&
    !input.after.end &&
    !input.after.breaks.length;
  if (onlyLeave && employee.kind === "employee" && employedOn(employee, workDate)) {
    if (!records(employee)) await leaveCompany(tx);
  } else checkDate(employee, workDate);
  await assertMonthOpen(tx, employeeId, workDate);
  const current = await getDay(tx, employeeId, workDate);
  const dayRevision = current?.revision ?? 0;
  if (dayRevision !== input.expectedRevision) throw stale();
  if (current?.leaveMinutes && !input.after.leave) {
    input = {
      ...input,
      after: {
        ...input.after,
        leaveMinutes: current.leaveMinutes,
        leaveDayMinutes: current.leaveDayMinutes!,
      },
    };
  }
  await assertLeaveChange(tx, employeeId, workDate, current, input.after);
  if (onlyLeave && current?.startAt && !records(employee))
    throw new SettingsError("勤務の記録があります");
  const working = workDate === todayInJapan() && !!current?.startAt && !current.endAt;
  if (scope === "self" && working) throw new SettingsError("退勤してから修正を申請してください");
  const after = await validateDay(tx, employeeId, workDate, input.after, working);
  if (paidDays(after.leave ?? null)) {
    const company = await tx.company.findFirst({
      select: { paidLeaveEnabled: true, attendanceEnabled: true },
    });
    if (workDate > todayInJapan()) {
      if (scope !== "company") throw new SettingsError("勤務日を確認してください");
      const config = await leaveCompany(tx);
      const { grants } = await leaveRecords(tx, employeeId);
      const { limit } = leaveLimit(
        employee,
        effectiveTerms(await settingsOf(tx), employee.workTerms),
        config.paidLeaveMonthDay,
        grants,
        todayInJapan(),
      );
      if (workDate > limit) throw new SettingsError("次の付与の期限までの日付を選んでください");
    }
    if (company?.paidLeaveEnabled && (scope === "self" || company.attendanceEnabled))
      await checkPaidDay(tx, employee, workDate);
    if (company?.paidLeaveEnabled && !input.allowAdvance)
      await assertLeaveAvailable(
        tx,
        employeeId,
        {
          date: workDate,
          days: paidDays(after.leave ?? null),
        },
        leaveDayMinutes(effectiveTerms(await settingsOf(tx), employee.workTerms)),
        scope === "company" ? "。前借りは休暇の画面で登録してください" : "",
      );
  }
  return {
    before: valueOf(current),
    after,
    dayRevision,
    reason: requiredText("理由", 500).parse(input.reason),
  };
}

export function enterWorkday(db: Db, input: DayInput) {
  return runInTransaction(db, async (tx) => {
    const { employeeId, workDate, actor } = input;
    const { before, after, reason } = await prepareChange(tx, input, "company");
    const saved = await writeDay(tx, employeeId, workDate, after, "entry", actor);
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "attendance_day",
      entityId: employeeId,
      action: "attendance_day.entry",
      before: { workDate, day: before },
      after: saved,
      reason,
    });
    return saved;
  });
}

export function requestCorrection(db: Db, input: DayInput) {
  return runInTransaction(db, async (tx) => {
    const { employeeId, workDate, actor } = input;
    const change = await prepareChange(tx, input, "self");
    const key = { employeeId, workDate: toDbDate(workDate) };
    if (
      await tx.attendanceCorrection.findFirst({
        where: { ...key, status: "pending" },
        select: { id: true },
      })
    )
      throw new SettingsError("この日は承認待ちの修正申請があります");
    const review = await startReview(tx, actor, change.reason);
    const row = await tx.attendanceCorrection.create({
      data: {
        id: newId(),
        ...key,
        ...change,
        before: toAuditJson(change.before),
        after: toAuditJson(change.after),
        ...review,
      },
    });
    if (row.approvalSkipped)
      await writeDay(tx, employeeId, workDate, change.after, "correction", actor);
    await recordReview(tx, "attendance_correction", actor, row);
    return row;
  });
}

async function finishCorrection(
  db: Db,
  input: ReviewInput,
  status: "approved" | "returned" | "withdrawn",
  comment?: string,
) {
  const { id, actor } = input;
  return runInTransaction(db, async (tx) => {
    await authorize(tx, actor, "review");
    await tx.$queryRaw`SELECT id FROM attendance_correction WHERE id = ${id} FOR UPDATE`;
    const row = await tx.attendanceCorrection.findUniqueOrThrow({ where: { id } });
    const employee = await lockEmployee(tx, row.employeeId);
    const workDate = fromDbDate(row.workDate);
    await assertMonthOpen(tx, row.employeeId, workDate);
    return finishReview(
      tx,
      "attendance_correction",
      input,
      row,
      status,
      comment,
      async () => {
        const { employeeId } = row;
        checkDate(employee, workDate);
        const current = await getDay(tx, employeeId, workDate);
        if ((current?.revision ?? 0) !== row.dayRevision) throw stale();
        const after = await validateDay(tx, employeeId, workDate, workdaySchema.parse(row.after));
        await assertLeaveChange(tx, employeeId, workDate, current, after);
        if (
          paidDays(after.leave ?? null) &&
          (await tx.company.findFirst({ select: { paidLeaveEnabled: true } }))?.paidLeaveEnabled
        ) {
          await checkPaidDay(tx, employee, workDate);
          await assertLeaveAvailable(
            tx,
            employeeId,
            {
              date: workDate,
              days: paidDays(after.leave ?? null),
            },
            leaveDayMinutes(effectiveTerms(await settingsOf(tx), employee.workTerms)),
          );
        }
        await writeDay(tx, employeeId, workDate, after, "correction", actor);
      },
      (data) => tx.attendanceCorrection.update({ where: { id }, data }),
    );
  });
}

export function withdrawCorrection(db: Db, input: ReviewInput) {
  return finishCorrection(db, input, "withdrawn");
}

export function decideCorrection(
  db: Db,
  input: ReviewInput & ({ decision: "approve" } | { decision: "return"; reason: string }),
) {
  if (input.decision === "approve") return finishCorrection(db, input, "approved");
  if (input.decision === "return") return finishCorrection(db, input, "returned", input.reason);
  throw new SettingsError("承認か差戻しを選んでください");
}

export async function listPendingCorrections(db: Db, userId: string) {
  return db.attendanceCorrection.findMany({
    where: pendingReview(userId),
    orderBy: [{ workDate: "asc" }, { id: "asc" }],
    select: {
      id: true,
      employeeId: true,
      employee: { select: { name: true } },
      workDate: true,
      before: true,
      after: true,
      reason: true,
      revision: true,
      dayRevision: true,
    },
  });
}

export async function getAttendanceCorrection(db: Db, id: string, actor: Actor) {
  await authorize(db, actor, "review");
  const row = await db.attendanceCorrection.findFirst({
    where: {
      id,
      ...(actor.role === "owner" || actor.role === "accountant"
        ? {}
        : { OR: [{ requestedBy: actor.id }, { approverId: actor.id }] }),
    },
    include: { employee: { select: { name: true } } },
  });
  if (!row) throw forbidden();
  const date = fromDbDate(row.workDate);
  const current = await getDay(db, row.employeeId, date);
  const today = todayInJapan();
  let editMonth: YearMonth | undefined;
  if (
    row.requestedBy === actor.id &&
    row.status === "returned" &&
    row.dayRevision === (current?.revision ?? 0) &&
    date <= today &&
    !(date === today && current?.startAt && !current.endAt)
  ) {
    const [employee, settings, history, latest] = await Promise.all([
      db.employee.findUnique({
        where: { id: row.employeeId },
        select: { ...employeeSelect, user: { select: { id: true } } },
      }),
      settingsOf(db),
      db.attendanceClosing.findMany({
        where: { employeeId: row.employeeId, reopenedAt: null },
        select: { month: true, startsOn: true, endsOn: true },
      }),
      db.attendanceCorrection.findFirst({
        where: { employeeId: row.employeeId, workDate: row.workDate },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true },
      }),
    ]);
    if (
      employee?.user?.id === actor.id &&
      records(employee) &&
      employedOn(employee, date) &&
      latest?.id === id &&
      !history.some((c) => c.startsOn <= row.workDate && row.workDate <= c.endsOn)
    )
      editMonth = periodMonth(date, settings.wageClosingDay, history);
  }
  return {
    ...row,
    before: workdaySchema.parse(row.before),
    after: workdaySchema.parse(row.after),
    current: valueOf(current),
    editMonth,
    currentRevision: current?.revision ?? 0,
  };
}

type Closing = { month: string; startsOn: Date; endsOn: Date };
export function periodFor(month: YearMonth, closingDay: number, closings: Closing[]) {
  const closed = closings.find((row) => row.month === month);
  if (closed) return { start: fromDbDate(closed.startsOn), end: fromDbDate(closed.endsOn) };
  const period = workPeriod(month, closingDay);
  const prior = closings.find((row) => row.month === shiftYearMonth(month, -1));
  const next = closings.find((row) => row.month === shiftYearMonth(month, 1));
  if (prior) period.start = addDays(fromDbDate(prior.endsOn), 1);
  if (next) period.end = addDays(fromDbDate(next.startsOn), -1);
  return period;
}

export function periodMonth(date: CalendarDate, closingDay: number, history: Closing[]) {
  const month = monthOfWorkDate(date, closingDay);
  const period = periodFor(month, closingDay, history);
  if (date < period.start) return shiftYearMonth(month, -1);
  if (date > period.end) return shiftYearMonth(month, 1);
  return month;
}

function dayKey(row: { employeeId: string; workDate: Date }) {
  return `${row.employeeId}:${fromDbDate(row.workDate)}`;
}

export async function workMonths(
  db: Db,
  settings: Required<WorkSettings>,
  months: readonly YearMonth[],
  employeeIds?: string[],
  includeContext = false,
  limitsOnly = false,
) {
  const filter = employeeIds ? { employeeId: { in: employeeIds } } : {};
  const [employees, closings] = await Promise.all([
    db.employee.findMany({
      where: employeeIds ? { id: { in: employeeIds } } : {},
      select: employeeSelect,
      orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
    db.attendanceClosing.findMany({
      where: { ...filter, reopenedAt: null },
      orderBy: { month: "asc" },
      select: {
        employeeId: true,
        month: true,
        startsOn: true,
        endsOn: true,
        payMonth: true,
        applied: true,
        closedAt: true,
        closedBy: true,
        nextDayType: true,
        overtimeExempt: true,
      },
    }),
  ]);
  const periods = employees.flatMap((employee) => {
    const history = closings.filter((row) => row.employeeId === employee.id);
    return months.map((month) => ({
      employee,
      history,
      month,
      period: periodFor(month, settings.wageClosingDay, history),
    }));
  });
  const relevant = periods.filter(
    ({ employee, period, history, month }) =>
      employeeIds ||
      history.some((c) => c.month === month) ||
      (records(employee) &&
        (employee.isActive || employee.leftOn !== null) &&
        (!employee.hiredOn || employee.hiredOn <= toDbDate(period.end)) &&
        (!employee.leftOn || employee.leftOn >= toDbDate(period.start))),
  );
  if (!relevant.length) return [];
  const first = relevant.map((row) => row.period.start).sort()[0]!;
  const last = relevant
    .map((row) => row.period.end)
    .sort()
    .at(-1)!;
  const range = {
    gte: toDbDate(includeContext ? addDays(weekBeginning(first, settings.weekStart), -1) : first),
    lte: toDbDate(includeContext ? addDays(weekBeginning(last, settings.weekStart), 7) : last),
  };
  const [savedDetails, holidays, days, corrections, overrides] = await Promise.all([
    db.attendanceClosing.findMany({
      where: {
        ...filter,
        reopenedAt: null,
        startsOn: { lte: range.lte },
        endsOn: { gte: range.gte },
      },
      select: { employeeId: true, month: true, days: true, summary: true },
    }),
    db.companyHoliday.findMany({
      where: { isActive: true, ...(includeContext && !limitsOnly ? {} : { date: range }) },
      select: { date: true },
      orderBy: { date: "asc" },
    }),
    db.attendanceDay.findMany({
      where: { ...filter, workDate: range },
      include: { integration: { select: { name: true } } },
    }),
    db.attendanceCorrection.findMany({
      where: { ...filter, workDate: range },
      select: {
        id: true,
        employeeId: true,
        workDate: true,
        status: true,
        revision: true,
        dayRevision: true,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    db.attendanceDayOverride.findMany({ where: { ...filter, workDate: range } }),
  ]);
  const details = new Map(savedDetails.map((c) => [`${c.employeeId}:${c.month}`, c]));
  const daysByDate = new Map(days.map((day) => [dayKey(day), day]));
  const types = new Map(overrides.map((row) => [dayKey(row), row.type]));
  const correctionsByDate = new Map<string, typeof corrections>();
  for (const correction of corrections) {
    const key = dayKey(correction);
    const group = correctionsByDate.get(key) ?? [];
    group.push(correction);
    correctionsByDate.set(key, group);
  }
  const companyHolidays = holidays.map((item) => fromDbDate(item.date));
  const now = new Date();
  const today = todayInJapan(now);
  return relevant.map(({ employee, history, period, month }) => {
    const saved = history.find((row) => row.month === month);
    const closing = saved && { ...saved, ...details.get(`${employee.id}:${month}`)! };
    const terms = effectiveTerms(settings, employee.workTerms);
    if (closing) terms.overtimeExempt = closing.overtimeExempt;
    const recordsAttendance = !!closing || records(employee);
    const start = includeContext
      ? addDays(weekBeginning(period.start, settings.weekStart), -1)
      : period.start;
    const end = includeContext
      ? addDays(weekBeginning(period.end, settings.weekStart), 7)
      : period.end;
    // Keep the preceding week's holiday allocation when the company calendar changes.
    const needsDays = !limitsOnly || (!closing && !terms.overtimeExempt);
    const closedDays = new Map<CalendarDate, AttendanceDayType>();
    for (const saved of needsDays ? history : []) {
      const next = addDays(fromDbDate(saved.endsOn), 1);
      if (saved.nextDayType && next >= start && next <= end)
        closedDays.set(next, saved.nextDayType);
      const payload = details.get(`${employee.id}:${saved.month}`);
      if (!payload || fromDbDate(saved.endsOn) < start || fromDbDate(saved.startsOn) > end)
        continue;
      for (const detail of payload.days as { date: CalendarDate; type: AttendanceDayType }[])
        closedDays.set(detail.date, detail.type);
    }
    const dates = [];
    let problemCount = 0;
    for (let date = start; needsDays && date <= end; date = addDays(date, 1)) {
      const key = `${employee.id}:${date}`;
      const row = date > today ? undefined : daysByDate.get(key);
      const day = valueOf(row ?? null);
      const problems = dayProblems(day, { now });
      const employed = employedOn(employee, date);
      const type =
        closedDays.get(date) ?? types.get(key) ?? scheduledType(date, terms, companyHolidays);
      const scheduled = recordsAttendance && employed && type === "workday";
      problemCount += problems.length;
      dates.push({
        workDate: date,
        scheduled,
        employed,
        type,
        attendanceCredit: row?.attendanceCredit ?? null,
        override: types.get(key) ?? null,
        editable: employed && recordsAttendance && !closing,
        day,
        revision: row?.revision ?? 0,
        source: row?.source ?? null,
        integrationName: row?.integration?.name,
        problems,
        minutes: day.end ? workedMinutes(day) : null,
        corrections: correctionsByDate.get(key) ?? [],
      });
    }
    return {
      employeeId: employee.id,
      name: employee.name,
      payType: employee.payrollReady === false ? ("monthly" as const) : employee.payType,
      period,
      month,
      terms,
      recordsAttendance,
      individual: individualHours(employee.workTerms),
      problemCount,
      days: dates,
      history,
      closing,
      companyHolidays,
      settings,
      now,
    };
  });
}

async function monthRows(
  db: Db,
  month: YearMonth | undefined,
  employeeId?: string,
  today?: CalendarDate,
) {
  const settings = await settingsOf(db);
  const current = monthOfWorkDate(today ?? todayInJapan(), settings.wageClosingDay);
  const selected = month && (!today || month <= current) ? month : current;
  const rows = await workMonths(db, settings, [selected], employeeId ? [employeeId] : undefined);
  return rows.map(
    ({
      employeeId,
      name,
      period,
      month,
      terms,
      recordsAttendance,
      individual,
      problemCount,
      days,
    }) => ({
      employeeId,
      name,
      period,
      month,
      terms,
      recordsAttendance,
      individual,
      problemCount,
      days,
    }),
  );
}

export async function listOwnMonth(
  db: Db,
  input: { employeeId: string; month?: YearMonth; actor: Actor; today?: CalendarDate },
) {
  await authorize(db, input.actor, "self", input.employeeId);
  const [own] = await monthRows(db, input.month, input.employeeId, input.today);
  if (!own) throw forbidden();
  return own;
}

export async function listAttendanceMonth(db: Db, input: { month: YearMonth; actor: Actor }) {
  await authorize(db, input.actor, "company_read");
  return monthRows(db, input.month);
}

export async function loadEmployeeAttendance(
  db: Db,
  input: { employeeId: string; month: YearMonth; actor: Actor },
) {
  await authorize(db, input.actor, "company_read");
  const [row] = await monthRows(db, input.month, input.employeeId);
  return row ?? null;
}

export async function listAttendanceEmployees(db: Db, actor: Actor) {
  await authorize(db, actor, "company_read");
  const employees = await db.employee.findMany({
    select: employeeSelect,
    orderBy: [{ name: "asc" }, { id: "asc" }],
    where: { isActive: true },
  });
  return employees.map((employee) => ({
    id: employee.id,
    name: employee.name,
    recordsAttendance: records(employee),
  }));
}
