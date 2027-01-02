import {
  leaveBalance,
  leaveAmount,
  increasedLeaveShortages,
  paidDays,
  proposeLeave,
  leaveExpiry,
  type PaidUse,
} from "@niho-finance/payroll";
import { displayDate, type CalendarDate } from "@niho-finance/ledger";
import { z } from "zod";
import type { LeaveGrant } from "./prisma";
import type { Db } from "./audit";
import { fromDbDate, todayInJapan, toDbDate } from "./dates";
import { SettingsError } from "./errors";

export async function leaveCompany(db: Db) {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      paidLeaveEnabled: true,
      hourlyLeaveEnabled: true,
      paidLeaveMonthDay: true,
      attendanceEnabled: true,
    },
  });
  if (!company?.paidLeaveEnabled) throw new SettingsError("有給休暇を有効にしてください");
  return company;
}

export const leaveSource = z.enum(["manual", "statutory", "opening"]);

function grantValue(g: LeaveGrant) {
  return {
    id: g.id,
    baseOn: fromDbDate(g.baseOn),
    expiresOn: fromDbDate(g.expiresOn),
    days: g.days,
    dayMinutes: g.dayMinutes,
    statutoryDays: g.statutoryDays,
    source: leaveSource.parse(g.source),
    openingUsed: g.openingUsed,
    advance: g.advance,
    memo: g.memo,
  };
}

export async function leaveRecordsByEmployee(db: Db, ids: string[]) {
  const employeeId = { in: ids };
  const [rows, requests, days] = await Promise.all([
    db.leaveGrant.findMany({
      where: { employeeId, cancelledAt: null },
      orderBy: { baseOn: "asc" },
    }),
    db.leaveRequest.findMany({
      where: { employeeId, status: "pending", cancelOf: null, kind: "paid" },
      select: {
        id: true,
        employeeId: true,
        dates: true,
        unit: true,
        minutes: true,
        dayMinutes: true,
      },
    }),
    db.attendanceDay.findMany({
      where: {
        employeeId,
        OR: [{ leave: { in: ["paid_leave", "half_paid_leave"] } }, { leaveMinutes: { gt: 0 } }],
      },
      select: {
        employeeId: true,
        workDate: true,
        leave: true,
        leaveMinutes: true,
        leaveDayMinutes: true,
      },
    }),
  ]);
  const records = new Map(
    ids.map((id) => [
      id,
      {
        grants: [] as ReturnType<typeof grantValue>[],
        uses: [] as PaidUse[],
        pending: [] as (PaidUse & { id: string })[],
      },
    ]),
  );
  for (const row of rows) records.get(row.employeeId)!.grants.push(grantValue(row));
  for (const day of days)
    records.get(day.employeeId)!.uses.push({
      date: fromDbDate(day.workDate),
      days: paidDays(day.leave),
      ...(day.leaveMinutes ? { minutes: day.leaveMinutes, dayMinutes: day.leaveDayMinutes } : {}),
    });
  for (const request of requests)
    for (const date of request.dates)
      records.get(request.employeeId)!.pending.push({
        id: request.id,
        date: fromDbDate(date),
        days: request.unit === "hour" ? 0 : request.unit === "half" ? 0.5 : 1,
        ...(request.minutes ? { minutes: request.minutes, dayMinutes: request.dayMinutes } : {}),
      });
  return records;
}

export async function leaveRecords(db: Db, employeeId: string) {
  return (await leaveRecordsByEmployee(db, [employeeId])).get(employeeId)!;
}

type Records = Awaited<ReturnType<typeof leaveRecords>>;
/** `remaining` is today's balance; `available` also takes off the planned and requested days. */
export function reservedBalance(
  { grants, uses, pending }: Records,
  today: CalendarDate,
  dayMinutes?: number,
) {
  const current = leaveBalance(grants, uses, today, today, dayMinutes);
  const all = [...uses, ...pending];
  const balance = leaveBalance(
    grants,
    all,
    today,
    all
      .map((u) => u.date)
      .sort()
      .at(-1) ?? today,
    dayMinutes,
  );
  return {
    ...balance,
    grants: current.grants,
    remaining: current.remaining,
    remainingMinutes: current.remainingMinutes,
    available: balance.remaining,
    availableMinutes: balance.remainingMinutes,
    plannedMinutes: uses
      .filter((u) => u.date > today)
      .reduce((sum, u) => sum + (u.minutes ?? 0), 0),
    requestedMinutes: pending.reduce((sum, u) => sum + (u.minutes ?? 0), 0),
    pending,
    planned: uses.filter((u) => u.date > today).reduce((n, u) => n + u.days, 0),
    requested: pending.reduce((n, u) => n + u.days, 0),
  };
}

export function leaveSchedule(terms: {
  weekdays: number[];
  legalHoliday: number;
  startMinutes: number;
  endMinutes: number;
  breakMinutes: number;
}) {
  const weekdays = terms.weekdays.filter((day) => day !== terms.legalHoliday).length;
  return {
    weekdays,
    weeklyMinutes: weekdays * (terms.endMinutes - terms.startMinutes - terms.breakMinutes),
  };
}

export function leaveLimit(
  employee: { hiredOn: Date | null },
  terms: Parameters<typeof leaveSchedule>[0],
  monthDay: string | null,
  grants: Records["grants"],
  today: CalendarDate,
) {
  const next = employee.hiredOn
    ? proposeLeave({
        hiredOn: fromDbDate(employee.hiredOn),
        today,
        monthDay,
        ...leaveSchedule(terms),
        granted: grants,
      }).baseOn
    : null;
  return {
    next,
    limit: next
      ? leaveExpiry(next)
      : (grants
          .map((g) => g.expiresOn)
          .sort()
          .at(-1) ?? today),
  };
}

export async function assertLeaveAvailable(
  db: Db,
  employeeId: string,
  use: PaidUse,
  dayMinutes: number,
  hint = "",
) {
  const records = await leaveRecords(db, employeeId);
  const today = todayInJapan();
  const before = reservedBalance(records, today, dayMinutes);
  const after = reservedBalance(
    { ...records, uses: [...records.uses.filter((u) => u.date !== use.date), use] },
    today,
    dayMinutes,
  );
  assertNoNewShortage(before, after, hint);
}

export function shortageMessage({ date, days, minutes }: PaidUse) {
  return displayDate(date) + " の有給休暇が " + leaveAmount(days, minutes) + "不足します";
}

export function assertNoNewShortage(
  before: ReturnType<typeof leaveBalance>,
  after: ReturnType<typeof leaveBalance>,
  hint = "",
) {
  const [missing] = increasedLeaveShortages(before, after);
  if (missing) throw new SettingsError(shortageMessage(missing) + hint);
}

export async function assertEmployeeLeave(
  tx: Db,
  before: { id: string; kind: string; leftOn: CalendarDate | null },
  next: { kind: string; leftOn: CalendarDate | null },
) {
  // Leave after the last day as an employee is settled first; the leave taken until then stays.
  const kindChanged = next.kind !== before.kind;
  const leftOnChanged = before.leftOn !== next.leftOn;
  const id = before.id;
  if (
    ((leftOnChanged && next.leftOn) || kindChanged) &&
    (await tx.company.findFirst({ select: { paidLeaveEnabled: true } }))?.paidLeaveEnabled
  ) {
    await tx.$queryRaw`SELECT id FROM employee WHERE id = ${id} FOR UPDATE`;
    const last = toDbDate(next.kind === "employee" && next.leftOn ? next.leftOn : todayInJapan());
    const [requests, taken] = await Promise.all([
      tx.leaveRequest.findMany({
        where: { employeeId: id, cancelOf: null, status: { in: ["approved", "pending"] } },
        select: { dates: true },
      }),
      tx.attendanceDay.count({
        where: {
          employeeId: id,
          workDate: { gt: last },
          OR: [
            {
              leave: {
                in: ["paid_leave", "half_paid_leave", "special_leave", "compensatory_leave"],
              },
            },
            { leaveMinutes: { gt: 0 } },
          ],
        },
      }),
    ]);
    if (taken || requests.some((row) => row.dates.some((day) => day > last)))
      throw new SettingsError(
        displayDate(fromDbDate(last)) + " より後の休暇があります。先に取り消してください",
      );
  }
}
