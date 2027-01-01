import { addDays, daysBetween, displayDate, type CalendarDate } from "@niho-finance/ledger";
import {
  increasedLeaveShortages,
  leaveDayMinutes,
  hourlyLimitExceeded,
  weekBeginning,
} from "@niho-finance/payroll";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { todayInJapan, toDbDate, fromDbDate } from "./dates";
import { SettingsError } from "./errors";
import type { ExpenseReportActor as Actor } from "./expense-reports";
import { expenseReportHistory } from "./expense-report-history";
import { newId } from "./ids";
import {
  leaveCompany,
  leaveRecords,
  leaveLimit,
  reservedBalance,
  shortageMessage,
} from "./paid-leave-records";
import type { LeaveRequest } from "./prisma";
import { requiredText } from "./schema-fields";
import { runInTransaction, lockSettings, type Tx } from "./transaction";
import {
  authorize,
  applyDayTypes,
  employeeSelect,
  lockEmployee,
  employedOn,
  settingsOf,
  effectiveTerms,
  scheduledType,
  assertMonthOpen,
  getDay,
  valueOf,
  validateDay,
  writeDay,
} from "./workdays";
import {
  startReview,
  recordReview,
  finishReview,
  pendingReview,
  type ReviewInput,
} from "./attendance-review";

const date = z.iso.date().transform((d) => d as CalendarDate);
const request = z
  .object({
    kind: z.enum(["paid", "special", "swap", "compensatory"]),
    unit: z.enum(["day", "half", "hour"]).default("day"),
    startsOn: date,
    endsOn: date.optional(),
    workOn: date.nullish(),
    specialLeaveTypeId: z.string().min(1).nullish(),
    minutes: z.coerce.number().int().min(0).multipleOf(60).default(0),
    reason: z.string().trim().max(500).optional(),
  })
  .transform((input) => ({ ...input, endsOn: input.endsOn ?? input.startsOn }))
  .refine((input) => {
    const { kind, unit, minutes, workOn, specialLeaveTypeId, startsOn, endsOn } = input;
    return (
      (kind === "paid" || unit === "day") &&
      (unit === "hour") === minutes > 0 &&
      (kind === "special") === !!specialLeaveTypeId &&
      (kind === "swap" || kind === "compensatory") === !!workOn &&
      (!workOn || (startsOn === endsOn && startsOn !== workOn)) &&
      (kind !== "compensatory" || startsOn > workOn!) &&
      daysBetween(startsOn, endsOn) < 366 &&
      (unit !== "hour" || startsOn === endsOn)
    );
  }, "種類・日付・単位を確認してください");
type Employee = Awaited<ReturnType<typeof lockEmployee>>;
type Request = z.infer<typeof request>;
const stale = () => new SettingsError("申請が変わりました。画面を読み込み直してください");
const forbidden = () => new SettingsError("この申請を扱う権限がありません");
const leaveFor = (unit: string) => (unit === "half" ? "half_paid_leave" : "paid_leave");
/** 代休は休日出勤日の区分も記録も変えないので、締めと取消は休む日だけで判定する。 */
const changedDates = (row: Pick<LeaveRequest, "kind" | "workOn" | "dates">) =>
  row.dates.filter((d) => row.kind !== "compensatory" || d.getTime() !== row.workOn!.getTime());

function swapWarning(
  kind: string,
  workOn: CalendarDate | null | undefined,
  rest: CalendarDate,
  weekStart: number,
) {
  return kind === "swap" &&
    workOn &&
    weekBeginning(workOn, weekStart) !== weekBeginning(rest, weekStart)
    ? "週の上限を超えた分は時間外になります"
    : null;
}

async function check(db: Db, employee: Employee, input: Request, exclude?: string) {
  const company = await leaveCompany(db);
  const today = todayInJapan();
  const { unit, kind, workOn, minutes, specialLeaveTypeId } = input;
  const rest = input.startsOn;
  const startsOn = workOn && workOn < rest ? workOn : rest;
  const endsOn = workOn && workOn > rest ? workOn : input.endsOn;
  if (
    employee.kind !== "employee" ||
    !employedOn(employee, today) ||
    !employedOn(employee, startsOn) ||
    !employedOn(employee, endsOn)
  )
    throw new SettingsError("在籍中の期間を選んでください");
  if (input.endsOn < rest) throw new SettingsError("期間を確認してください");
  const employeeId = employee.id;
  const [settings, records] = await Promise.all([settingsOf(db), leaveRecords(db, employeeId)]);
  const terms = effectiveTerms(settings, employee.workTerms);
  const { limit, next } = leaveLimit(
    employee,
    terms,
    company.paidLeaveMonthDay,
    records.grants,
    today,
  );
  if (kind === "paid" && endsOn > limit)
    throw new SettingsError("次の付与の期限までの日付を選んでください");
  const dayMinutes = leaveDayMinutes(terms);
  if (unit === "hour" && !company.hourlyLeaveEnabled)
    throw new SettingsError("時間単位の有給休暇を有効にしてください");
  if (minutes > dayMinutes)
    throw new SettingsError("時間数は " + dayMinutes / 60 + " 時間までにしてください");
  if (workOn && !company.attendanceEnabled) throw new SettingsError("勤怠を有効にしてください");
  if (workOn && employee.workTerms?.recordsAttendance === false)
    throw new SettingsError("勤怠の記録対象を確認してください");
  const range = { gte: toDbDate(startsOn), lte: toDbDate(endsOn) };
  const [holidays, overrides, closings, days, requests, special] = await Promise.all([
    db.companyHoliday.findMany({ where: { date: range, isActive: true }, select: { date: true } }),
    db.attendanceDayOverride.findMany({ where: { employeeId, workDate: range } }),
    db.attendanceClosing.findMany({
      where: {
        employeeId,
        reopenedAt: null,
        startsOn: { lte: range.lte },
        endsOn: { gte: toDbDate(addDays(startsOn, -1)) },
      },
      select: { startsOn: true, endsOn: true, nextDayType: true },
    }),
    db.attendanceDay.findMany({
      where: {
        employeeId,
        OR: [
          { workDate: range },
          { workDate: { lt: range.gte }, endAt: { gt: new Date(startsOn + "T00:00:00+09:00") } },
        ],
      },
      select: {
        workDate: true,
        leave: true,
        leaveMinutes: true,
        attendanceCredit: true,
        startAt: true,
        endAt: true,
      },
    }),
    db.leaveRequest.findMany({
      where: {
        employeeId,
        cancelOf: null,
        status: { in: ["pending", "approved"] },
        ...(exclude ? { id: { not: exclude } } : {}),
      },
      select: { dates: true, specialLeaveTypeId: true },
    }),
    specialLeaveTypeId
      ? db.specialLeaveType.findFirst({
          where: {
            companyId: company.id,
            id: specialLeaveTypeId,
            ...(exclude ? {} : { active: true }),
          },
        })
      : null,
  ]);
  const dates: CalendarDate[] = [];
  const holidayDates = holidays.map((h) => fromDbDate(h.date));
  const override = (day: CalendarDate) =>
    overrides.find((o) => fromDbDate(o.workDate) === day)?.type ?? null;
  const typeOf = (day: CalendarDate) =>
    closings.find((c) => fromDbDate(c.endsOn) === addDays(day, -1))?.nextDayType ??
    override(day) ??
    scheduledType(day, terms, holidayDates);
  if (workOn) dates.push(startsOn, endsOn);
  else
    for (let day = startsOn; day <= endsOn; day = addDays(day, 1)) {
      if (typeOf(day) === "workday") dates.push(day);
    }
  const holidayType = workOn ? typeOf(workOn) : null;
  const warning = swapWarning(kind, workOn, rest, settings.weekStart);
  let error: string | null = dates.length ? null : "労働日を含む期間を選んでください";
  if (workOn && (typeOf(rest) !== "workday" || holidayType === "workday"))
    error = "働く日には休日、休む日には労働日を選んでください";
  if (specialLeaveTypeId && !special) error = "利用できる特別休暇を選んでください";
  const changed = kind === "compensatory" ? [rest] : dates;
  if (
    closings.some((c) => changed.some((d) => c.startsOn <= toDbDate(d) && toDbDate(d) <= c.endsOn))
  )
    error = "締めた期間が含まれています";
  for (const day of dates) {
    if (error) break;
    const current = days.find((d) => fromDbDate(d.workDate) === day);
    const overlap = days.some(
      (d) => fromDbDate(d.workDate) < day && d.endAt && d.endAt > new Date(day + "T00:00:00+09:00"),
    );
    if (
      requests.some((r) => r.dates.some((d) => fromDbDate(d) === day)) ||
      current?.leave ||
      current?.leaveMinutes ||
      current?.attendanceCredit ||
      (unit === "day" &&
        (overlap || current?.startAt) &&
        !(kind === "compensatory" && day === workOn))
    )
      error = displayDate(day) + " に勤務または休暇の記録があります";
    if (!error && kind === "compensatory" && day === workOn && !current?.endAt)
      error = "退勤済みの休日を選んでください";
  }
  // A later change to the type does not reach a request already made.
  if (!error && !exclude && special?.annualLimit) {
    const used = requests
      .filter((r) => r.specialLeaveTypeId === special.id)
      .flatMap((r) => r.dates.map(fromDbDate));
    const all = [...used, ...dates];
    const yearly = new Map<string, number>();
    for (const date of all) {
      const year = date.slice(0, 4);
      yearly.set(year, (yearly.get(year) ?? 0) + 1);
    }
    if (dates.some((d) => yearly.get(d.slice(0, 4))! > special.annualLimit!))
      error = "特別休暇の年間上限を超えています";
  }
  if (!error && kind === "paid") {
    const pending = records.pending.filter((p) => p.id !== exclude);
    const proposed = dates.map((date) => ({
      date,
      days: unit === "hour" ? 0 : unit === "half" ? 0.5 : 1,
      minutes,
      dayMinutes,
      id: "",
    }));
    const before = reservedBalance({ ...records, pending }, today, dayMinutes);
    const balance = reservedBalance(
      { ...records, pending: [...pending, ...proposed] },
      today,
      dayMinutes,
    );
    const [shortage] = increasedLeaveShortages(before, balance);
    if (shortage)
      error = next && endsOn >= next ? "次の付与の後に申請してください" : shortageMessage(shortage);
    const { grants } = records;
    const uses = [...records.uses, ...pending];
    if (
      minutes &&
      hourlyLimitExceeded(grants, [...uses, ...proposed], dayMinutes, { grants, uses })
    )
      error = "時間単位の年 5 日分を超えています";
  }
  return {
    dates,
    calendarDays: workOn ? 1 : daysBetween(startsOn, endsOn) + 1,
    error,
    warning,
    details: {
      dayMinutes: minutes ? dayMinutes : null,
      holidayType,
      priorWorkType: workOn ? override(workOn) : null,
      priorRestType: workOn ? override(rest) : null,
    },
  };
}

function requestInput(row: LeaveRequest) {
  const workOn = row.workOn && fromDbDate(row.workOn);
  return request.parse({
    ...row,
    workOn,
    startsOn: workOn
      ? row.dates.map(fromDbDate).find((day) => day !== workOn)
      : fromDbDate(row.startsOn),
    endsOn: workOn ? undefined : fromDbDate(row.endsOn),
    reason: row.reason ?? undefined,
  });
}

export async function previewLeaveRequest(
  db: Db,
  actor: Actor,
  employeeId: string,
  input: unknown,
  company = false,
) {
  await authorize(db, actor, company ? "company" : "self", employeeId);
  const employee = await db.employee.findUniqueOrThrow({
    where: { id: employeeId },
    select: employeeSelect,
  });
  const { dates, calendarDays, error, warning } = await check(db, employee, request.parse(input));
  return { dates, calendarDays, error, ...(warning ? { warning } : {}) };
}

async function apply(tx: Tx, actor: Actor, row: LeaveRequest, cancel: boolean) {
  const { employeeId } = row;
  const workOn = row.workOn && fromDbDate(row.workOn);
  for (const date of changedDates(row)) await assertMonthOpen(tx, employeeId, fromDbDate(date));
  if (row.kind === "swap" && workOn) {
    const rest = row.dates.map(fromDbDate).find((d) => d !== workOn)!;
    await applyDayTypes(
      tx,
      {
        employeeId,
        days: [
          { workDate: workOn, type: cancel ? row.priorWorkType : "workday" },
          { workDate: rest, type: cancel ? row.priorRestType : row.holidayType },
        ],
      },
      actor,
      row.id,
    );
    return;
  }
  const special = row.specialLeaveTypeId
    ? await tx.specialLeaveType.findUniqueOrThrow({ where: { id: row.specialLeaveTypeId } })
    : null;
  for (const date of changedDates(row)) {
    const workDate = fromDbDate(date);
    const before = await getDay(tx, employeeId, workDate);
    const leave = row.minutes
      ? null
      : special
        ? "special_leave"
        : workOn
          ? "compensatory_leave"
          : leaveFor(row.unit);
    if (
      cancel &&
      (!before ||
        before.leave !== leave ||
        before.leaveMinutes !== row.minutes ||
        before.specialLeaveTypeId !== row.specialLeaveTypeId)
    )
      throw stale();
    const { start, end, breaks } = valueOf(before);
    const base = { start, end, breaks, leave: null };
    const day = cancel
      ? base
      : await validateDay(
          tx,
          employeeId,
          workDate,
          {
            ...base,
            leave,
            ...(row.minutes ? { leaveMinutes: row.minutes, leaveDayMinutes: row.dayMinutes! } : {}),
            ...(special ? { specialLeaveTypeId: special.id, specialLeavePaid: special.paid } : {}),
          },
          !!start && !end,
        );
    const after = await writeDay(tx, employeeId, workDate, day, "correction", actor);
    await appendAuditLog(tx, {
      actor: actor.email,
      entity: "attendance_day",
      entityId: employeeId,
      action: cancel ? "attendance_day.cancel_leave" : "attendance_day.leave",
      before: { workDate, day: valueOf(before) },
      after,
      reason: row.reason,
    });
  }
}

async function cancelOriginal(tx: Tx, actor: Actor, original: LeaveRequest, reason: string | null) {
  if (original.status !== "approved" || original.cancelOf) throw stale();
  await apply(tx, actor, original, true);
  const history = [
    ...expenseReportHistory(original.history),
    { action: "取消", by: actor.email, at: new Date().toISOString(), reason: reason ?? "" },
  ];
  const after = await tx.leaveRequest.update({
    where: { id: original.id },
    data: { status: "cancelled", revision: { increment: 1 }, history },
  });
  await appendAuditLog(tx, {
    actor: actor.email,
    entity: "leave_request",
    entityId: original.id,
    action: "leave_request.cancel",
    before: original,
    after,
    reason,
  });
}

async function submit(
  tx: Tx,
  actor: Actor,
  employeeId: string,
  input: Request,
  dates: Date[],
  details: Pick<LeaveRequest, "dayMinutes" | "holidayType" | "priorWorkType" | "priorRestType">,
  original?: LeaveRequest,
  direct = false,
) {
  const reason = input.reason || null;
  const review = direct
    ? {
        requestedBy: actor.id,
        approverId: null,
        approvalSkipped: true,
        status: "approved" as const,
        history: [
          {
            action: "会社登録",
            at: new Date().toISOString(),
            by: actor.email,
            reason: reason ?? "",
          },
        ],
      }
    : await startReview(tx, actor, reason, original ? "取消申請" : "申請");
  const row = await tx.leaveRequest.create({
    data: {
      id: newId(),
      employeeId,
      kind: input.kind,
      unit: input.unit,
      startsOn: input.workOn ? dates[0]! : toDbDate(input.startsOn),
      endsOn: input.workOn ? dates.at(-1)! : toDbDate(input.endsOn),
      workOn: input.workOn ? toDbDate(input.workOn) : null,
      minutes: input.minutes,
      specialLeaveTypeId: input.specialLeaveTypeId,
      dayMinutes: details.dayMinutes,
      holidayType: details.holidayType,
      priorWorkType: details.priorWorkType,
      priorRestType: details.priorRestType,
      dates,
      reason,
      cancelOf: original?.id ?? null,
      ...review,
    },
  });
  if (row.approvalSkipped) {
    if (original) await cancelOriginal(tx, actor, original, reason);
    else await apply(tx, actor, row, false);
  }
  await recordReview(tx, "leave_request", actor, row);
  return row;
}

export function requestLeave(
  db: Db,
  actor: Actor,
  employeeId: string,
  input: unknown,
  direct = false,
) {
  return runInTransaction(db, async (tx) => {
    await authorize(tx, actor, direct ? "company" : "self", employeeId);
    await lockSettings(tx, "company");
    const employee = await lockEmployee(tx, employeeId);
    const parsed = request.parse(input);
    const { dates, error, details } = await check(tx, employee, parsed);
    if (error) throw new SettingsError(error);
    return submit(tx, actor, employeeId, parsed, dates.map(toDbDate), details, undefined, direct);
  });
}

async function locked(tx: Tx, input: ReviewInput) {
  await lockSettings(tx, "company");
  await leaveCompany(tx);
  const where = { id: input.id };
  const { employeeId } = await tx.leaveRequest.findUniqueOrThrow({
    where,
    select: { employeeId: true },
  });
  const employee = await lockEmployee(tx, employeeId);
  const row = await tx.leaveRequest.findUniqueOrThrow({ where });
  if (row.revision !== input.expectedRevision) throw stale();
  return { employee, row };
}

export function requestLeaveCancellation(db: Db, input: ReviewInput) {
  return runInTransaction(db, async (tx) => {
    const { actor } = input;
    await authorize(tx, actor, "review");
    const { row } = await locked(tx, input);
    await authorize(tx, actor, "self", row.employeeId);
    if (row.requestedBy !== actor.id) throw forbidden();
    const dates = changedDates(row).map(fromDbDate);
    if (row.status !== "approved" || row.cancelOf || dates[0]! <= todayInJapan())
      throw new SettingsError("取得日の前に取り消しを申請してください");
    if (await tx.leaveRequest.findFirst({ where: { cancelOf: row.id, status: "pending" } }))
      throw new SettingsError("取り消しを申請中です");
    for (const day of dates) await assertMonthOpen(tx, row.employeeId, day);
    return submit(
      tx,
      actor,
      row.employeeId,
      { ...requestInput(row), reason: undefined },
      row.dates,
      row,
      row,
    );
  });
}

export function cancelLeaveRequest(db: Db, input: ReviewInput, reason: string) {
  return runInTransaction(db, async (tx) => {
    await authorize(tx, input.actor, "company");
    const { row } = await locked(tx, input);
    const comment = requiredText("取消理由", 500).parse(reason);
    for (const day of changedDates(row)) await assertMonthOpen(tx, row.employeeId, fromDbDate(day));
    const pending = await tx.leaveRequest.findFirst({
      where: { cancelOf: row.id, status: "pending" },
    });
    if (pending) {
      const history = [
        ...expenseReportHistory(pending.history),
        {
          action: "会社取消",
          at: new Date().toISOString(),
          by: input.actor.email,
          reason: comment,
        },
      ];
      const after = await tx.leaveRequest.update({
        where: { id: pending.id },
        data: { status: "cancelled", revision: { increment: 1 }, history },
      });
      await tx.notification.updateMany({
        where: { kind: "leave_request_requested", resourceId: pending.id, status: "pending" },
        data: { status: "skipped" },
      });
      await appendAuditLog(tx, {
        actor: input.actor.email,
        entity: "leave_request",
        entityId: pending.id,
        action: "leave_request.cancel",
        before: pending,
        after,
        reason: comment,
      });
    }
    await cancelOriginal(tx, input.actor, row, comment);
  });
}

export function reviewLeaveRequest(
  db: Db,
  input: ReviewInput & { decision: "approve" | "return" | "withdraw"; reason?: string },
) {
  return runInTransaction(db, async (tx) => {
    await authorize(tx, input.actor, "review");
    const { employee, row } = await locked(tx, input);
    const status = { approve: "approved", return: "returned", withdraw: "withdrawn" } as const;
    if (!Object.hasOwn(status, input.decision)) throw new SettingsError("操作を確認してください");
    return finishReview(
      tx,
      "leave_request",
      input,
      row,
      status[input.decision],
      input.reason,
      async () => {
        if (row.cancelOf) {
          const original = await tx.leaveRequest.findUniqueOrThrow({ where: { id: row.cancelOf } });
          if (original.employeeId !== row.employeeId) throw forbidden();
          await cancelOriginal(tx, input.actor, original, row.reason);
          return;
        }
        const parsed = requestInput(row);
        const { dates, error, details } = await check(tx, employee, parsed, row.id);
        if (
          details.dayMinutes !== row.dayMinutes ||
          details.holidayType !== row.holidayType ||
          details.priorWorkType !== row.priorWorkType ||
          details.priorRestType !== row.priorRestType
        )
          throw stale();
        if (error) throw new SettingsError(error);
        if (dates.join() !== row.dates.map(fromDbDate).join())
          throw new SettingsError("労働日が変わりました。もう一度申請してください");
        await apply(tx, input.actor, row, false);
      },
      (data) => tx.leaveRequest.update({ where: { id: row.id }, data }),
    );
  });
}

const specialName = { specialLeaveType: { select: { name: true, paid: true } } };
const employeeName = { ...specialName, employee: { select: { name: true } } };
export async function listPendingLeaveRequests(db: Db, userId: string) {
  return db.leaveRequest.findMany({
    where: pendingReview(userId),
    include: employeeName,
    orderBy: { startsOn: "asc" },
  });
}

export async function listCompanyLeaveRequests(db: Db, actor: Actor) {
  await authorize(db, actor, "company_read");
  await leaveCompany(db);
  return db.leaveRequest.findMany({
    where: { status: "pending" },
    include: employeeName,
    orderBy: { startsOn: "asc" },
  });
}

export async function getLeaveRequest(db: Db, actor: Actor, id: string) {
  await authorize(db, actor, "review");
  await leaveCompany(db);
  const company = actor.role === "owner" || actor.role === "accountant";
  const row = await db.leaveRequest.findFirst({
    where: {
      id,
      ...(company
        ? {}
        : {
            OR: [
              { requestedBy: actor.id },
              { approverId: actor.id },
              { employee: { user: { id: actor.id } } },
            ],
          }),
    },
    include: {
      ...employeeName,
      cancellations: { where: { status: "pending" }, select: { id: true } },
    },
  });
  if (!row) throw forbidden();
  const closed = await db.attendanceClosing.findMany({
    where: {
      employeeId: row.employeeId,
      reopenedAt: null,
      startsOn: { lte: row.endsOn },
      endsOn: { gte: row.startsOn },
    },
    select: { startsOn: true, endsOn: true },
  });
  const warning =
    row.workOn && (row.status === "pending" || row.status === "approved")
      ? swapWarning(
          row.kind,
          fromDbDate(row.workOn),
          fromDbDate(row.dates.find((d) => d.getTime() !== row.workOn!.getTime())!),
          (await settingsOf(db)).weekStart,
        )
      : null;
  const changed = changedDates(row);
  return {
    ...row,
    warning,
    changesFrom: fromDbDate(changed[0]!),
    closed: changed.some((day) => closed.some((c) => c.startsOn <= day && day <= c.endsOn)),
  };
}

export async function loadOwnLeave(db: Db, actor: Actor, employeeId: string) {
  await authorize(db, actor, "self", employeeId);
  const company = await leaveCompany(db);
  const employee = await db.employee.findUniqueOrThrow({
    where: { id: employeeId },
    select: employeeSelect,
  });
  const today = todayInJapan();
  if (employee.kind !== "employee" || !employedOn(employee, today)) return null;
  const [records, settings, requests] = await Promise.all([
    leaveRecords(db, employeeId),
    settingsOf(db),
    db.leaveRequest.findMany({
      where: { employeeId },
      include: specialName,
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const terms = effectiveTerms(settings, employee.workTerms);
  const { limit } = leaveLimit(employee, terms, company.paidLeaveMonthDay, records.grants, today);
  const balance = reservedBalance(records, today, leaveDayMinutes(terms));
  const attendanceEnabled =
    company.attendanceEnabled && employee.workTerms?.recordsAttendance !== false;
  const holidays = attendanceEnabled ? await holidayWorkdays(db, employee, terms) : [];
  return {
    ...balance,
    holidays,
    hourlyLeaveEnabled: company.hourlyLeaveEnabled,
    attendanceEnabled,
    specialTypes: await db.specialLeaveType.findMany({
      where: { companyId: company.id, active: true },
      select: { id: true, name: true, paid: true },
      orderBy: { name: "asc" },
    }),
    today,
    limit,
    requests,
    uses: records.uses.sort((a, b) => b.date.localeCompare(a.date)),
  };
}

export async function holidayWorkdays(
  db: Db,
  employee: Employee,
  terms: ReturnType<typeof effectiveTerms>,
) {
  const employeeId = employee.id;
  const [days, overrides, holidays, requests] = await Promise.all([
    db.attendanceDay.findMany({
      where: { employeeId, endAt: { not: null } },
      select: { workDate: true },
      orderBy: { workDate: "desc" },
    }),
    db.attendanceDayOverride.findMany({ where: { employeeId } }),
    db.companyHoliday.findMany({ where: { isActive: true }, select: { date: true } }),
    db.leaveRequest.findMany({
      where: { employeeId, cancelOf: null, status: { in: ["approved", "pending"] } },
      select: { dates: true },
    }),
  ]);
  const dates = holidays.map((h) => fromDbDate(h.date));
  const used = new Set(requests.flatMap((r) => r.dates.map(fromDbDate)));
  return days
    .map((d) => fromDbDate(d.workDate))
    .filter(
      (day) =>
        !used.has(day) &&
        employedOn(employee, day) &&
        (overrides.find((o) => fromDbDate(o.workDate) === day)?.type ??
          scheduledType(day, terms, dates)) !== "workday",
    );
}
