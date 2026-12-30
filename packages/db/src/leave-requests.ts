import { addDays, daysBetween, displayDate, type CalendarDate } from "@niho-finance/ledger";
import { increasedLeaveShortage } from "@niho-finance/payroll";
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
import { requiredText } from "./schemas";
import { runInTransaction, lockSettings, type Tx } from "./transaction";
import {
  authorize,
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
const request = z.object({
  kind: z.literal("paid"),
  unit: z.enum(["day", "half"]),
  startsOn: date,
  endsOn: date,
  reason: z.string().trim().max(500).optional(),
});
type Employee = Awaited<ReturnType<typeof lockEmployee>>;
type Request = z.infer<typeof request>;
const stale = () => new SettingsError("申請が変わりました。画面を読み込み直してください");
const forbidden = () => new SettingsError("この申請を扱う権限がありません");
const leaveFor = (unit: string) => (unit === "half" ? "half_paid_leave" : "paid_leave");

async function check(db: Db, employee: Employee, input: Request, exclude?: string) {
  const company = await leaveCompany(db);
  const today = todayInJapan();
  const { startsOn, endsOn, unit } = input;
  if (
    employee.kind !== "employee" ||
    !employedOn(employee, today) ||
    !employedOn(employee, startsOn) ||
    !employedOn(employee, endsOn)
  )
    throw new SettingsError("在籍中の期間を選んでください");
  if (endsOn < startsOn) throw new SettingsError("期間を確認してください");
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
  if (endsOn > limit) throw new SettingsError("次の付与の期限までの日付を選んでください");
  const range = { gte: toDbDate(startsOn), lte: toDbDate(endsOn) };
  const [holidays, overrides, closings, days] = await Promise.all([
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
      select: { workDate: true, leave: true, attendanceCredit: true, startAt: true, endAt: true },
    }),
  ]);
  const dates: CalendarDate[] = [];
  const holidayDates = holidays.map((h) => fromDbDate(h.date));
  for (let day = startsOn; day <= endsOn; day = addDays(day, 1)) {
    const prior = closings.find((c) => fromDbDate(c.endsOn) === addDays(day, -1));
    const type =
      prior?.nextDayType ??
      overrides.find((o) => fromDbDate(o.workDate) === day)?.type ??
      scheduledType(day, terms, holidayDates);
    if (type !== "workday") continue;
    dates.push(day);
  }
  const pending = records.pending.filter((p) => p.id !== exclude);
  const proposed = dates.map((date) => ({ date, days: unit === "half" ? 0.5 : 1, id: "" }));
  const balance = reservedBalance({ ...records, pending: [...pending, ...proposed] }, today);
  let error: string | null = dates.length ? null : "労働日を含む期間を選んでください";
  if (closings.some((c) => c.endsOn >= range.gte)) error = "締めた期間が含まれています";
  for (const day of dates) {
    if (error) break;
    if (
      pending.some((p) => p.date === day) ||
      days.some(
        (d) =>
          (fromDbDate(d.workDate) === day && (d.startAt || d.leave || d.attendanceCredit)) ||
          (fromDbDate(d.workDate) < day && d.endAt && d.endAt > new Date(day + "T00:00:00+09:00")),
      )
    )
      error = displayDate(day) + " に勤務または休暇の記録があります";
  }
  const before = reservedBalance({ ...records, pending }, today);
  const shortage = increasedLeaveShortage(before, balance);
  if (!error && shortage)
    error = next && endsOn >= next ? "次の付与の後に申請してください" : shortageMessage(shortage);
  return { dates, calendarDays: daysBetween(startsOn, endsOn) + 1, error };
}

export async function previewLeaveRequest(
  db: Db,
  actor: Actor,
  employeeId: string,
  input: unknown,
) {
  await authorize(db, actor, "self", employeeId);
  const employee = await db.employee.findUniqueOrThrow({
    where: { id: employeeId },
    select: employeeSelect,
  });
  return check(db, employee, request.parse(input));
}

async function apply(tx: Tx, actor: Actor, row: LeaveRequest, cancel: boolean) {
  const { employeeId } = row;
  for (const date of row.dates) {
    const workDate = fromDbDate(date);
    await assertMonthOpen(tx, employeeId, workDate);
    const before = await getDay(tx, employeeId, workDate);
    const leave = leaveFor(row.unit);
    if (cancel && before?.leave !== leave) throw stale();
    const day = cancel
      ? { ...valueOf(before), leave: null }
      : await validateDay(tx, employeeId, workDate, { ...valueOf(before), leave });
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
  original?: LeaveRequest,
) {
  const reason = input.reason || null;
  const review = await startReview(tx, actor, reason, original ? "取消申請" : "申請");
  const row = await tx.leaveRequest.create({
    data: {
      id: newId(),
      employeeId,
      kind: input.kind,
      unit: input.unit,
      startsOn: toDbDate(input.startsOn),
      endsOn: toDbDate(input.endsOn),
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

export function requestLeave(db: Db, actor: Actor, employeeId: string, input: unknown) {
  return runInTransaction(db, async (tx) => {
    await authorize(tx, actor, "self", employeeId);
    await lockSettings(tx, "company");
    const employee = await lockEmployee(tx, employeeId);
    const parsed = request.parse(input);
    const { dates, error } = await check(tx, employee, parsed);
    if (error) throw new SettingsError(error);
    return submit(tx, actor, employeeId, parsed, dates.map(toDbDate));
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
    if (row.status !== "approved" || row.cancelOf || fromDbDate(row.dates[0]!) <= todayInJapan())
      throw new SettingsError("取得日の前に取り消しを申請してください");
    if (await tx.leaveRequest.findFirst({ where: { cancelOf: row.id, status: "pending" } }))
      throw new SettingsError("取り消しを申請中です");
    for (const day of row.dates) await assertMonthOpen(tx, row.employeeId, fromDbDate(day));
    return submit(
      tx,
      actor,
      row.employeeId,
      request.parse({
        ...row,
        startsOn: fromDbDate(row.startsOn),
        endsOn: fromDbDate(row.endsOn),
        reason: undefined,
      }),
      row.dates,
      row,
    );
  });
}

export function cancelLeaveRequest(db: Db, input: ReviewInput, reason: string) {
  return runInTransaction(db, async (tx) => {
    await authorize(tx, input.actor, "company");
    const { row } = await locked(tx, input);
    const comment = requiredText("取消理由", 500).parse(reason);
    for (const day of row.dates) await assertMonthOpen(tx, row.employeeId, fromDbDate(day));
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
        const parsed = request.parse({
          ...row,
          startsOn: fromDbDate(row.startsOn),
          endsOn: fromDbDate(row.endsOn),
          reason: row.reason ?? undefined,
        });
        const { dates, error } = await check(tx, employee, parsed, row.id);
        if (error) throw new SettingsError(error);
        if (dates.join() !== row.dates.map(fromDbDate).join())
          throw new SettingsError("労働日が変わりました。もう一度申請してください");
        await apply(tx, input.actor, row, false);
      },
      (data) => tx.leaveRequest.update({ where: { id: row.id }, data }),
    );
  });
}

const employeeName = { employee: { select: { name: true } } };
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
      ...(company ? {} : { OR: [{ requestedBy: actor.id }, { approverId: actor.id }] }),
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
  return {
    ...row,
    closed: row.dates.some((day) => closed.some((c) => c.startsOn <= day && day <= c.endsOn)),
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
      where: { employeeId, requestedBy: actor.id },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const { limit } = leaveLimit(
    employee,
    effectiveTerms(settings, employee.workTerms),
    company.paidLeaveMonthDay,
    records.grants,
    today,
  );
  const { remaining, available, planned, requested, expiring } = reservedBalance(records, today);
  return {
    remaining,
    available,
    planned,
    requested,
    expiring,
    today,
    limit,
    requests,
    uses: records.uses.sort((a, b) => b.date.localeCompare(a.date)),
  };
}
