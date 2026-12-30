import {
  leaveBalance,
  increasedLeaveShortage,
  paidDays,
  proposeLeave,
  leaveExpiry,
  type PaidUse,
} from "@niho-finance/payroll";
import { displayDate, type CalendarDate } from "@niho-finance/ledger";
import { z } from "zod";
import type { LeaveGrant } from "./prisma";
import type { Db } from "./audit";
import { fromDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";

export async function leaveCompany(db: Db) {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, paidLeaveEnabled: true, paidLeaveMonthDay: true, attendanceEnabled: true },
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
      where: { employeeId, status: "pending", cancelOf: null },
      select: { id: true, employeeId: true, dates: true, unit: true },
    }),
    db.attendanceDay.findMany({
      where: { employeeId, leave: { in: ["paid_leave", "half_paid_leave"] } },
      select: { employeeId: true, workDate: true, leave: true },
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
    records
      .get(day.employeeId)!
      .uses.push({ date: fromDbDate(day.workDate), days: paidDays(day.leave) });
  for (const request of requests)
    for (const date of request.dates)
      records.get(request.employeeId)!.pending.push({
        id: request.id,
        date: fromDbDate(date),
        days: request.unit === "half" ? 0.5 : 1,
      });
  return records;
}

export async function leaveRecords(db: Db, employeeId: string) {
  return (await leaveRecordsByEmployee(db, [employeeId])).get(employeeId)!;
}

type Records = Awaited<ReturnType<typeof leaveRecords>>;
/** `remaining` is today's balance; `available` also takes off the planned and requested days. */
export function reservedBalance({ grants, uses, pending }: Records, today: CalendarDate) {
  const current = leaveBalance(grants, uses, today);
  const all = [...uses, ...pending];
  const balance = leaveBalance(
    grants,
    all,
    today,
    all
      .map((u) => u.date)
      .sort()
      .at(-1) ?? today,
  );
  return {
    ...balance,
    grants: current.grants,
    remaining: current.remaining,
    available: balance.remaining,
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

export async function assertLeaveAvailable(db: Db, employeeId: string, use: PaidUse) {
  const records = await leaveRecords(db, employeeId);
  const today = todayInJapan();
  const before = reservedBalance(records, today);
  const after = reservedBalance(
    { ...records, uses: [...records.uses.filter((u) => u.date !== use.date), use] },
    today,
  );
  assertNoNewShortage(before, after);
}

export function shortageMessage({ date, days }: PaidUse) {
  return displayDate(date) + " の有給休暇が " + days + " 日不足します";
}

export function assertNoNewShortage(
  before: ReturnType<typeof leaveBalance>,
  after: ReturnType<typeof leaveBalance>,
) {
  const missing = increasedLeaveShortage(before, after);
  if (missing) throw new SettingsError(shortageMessage(missing));
}
