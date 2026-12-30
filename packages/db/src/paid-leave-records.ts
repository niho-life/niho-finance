import { leaveBalance, paidDays, type PaidUse } from "@niho-finance/payroll";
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
  const [rows, days] = await Promise.all([
    db.leaveGrant.findMany({
      where: { employeeId, cancelledAt: null },
      orderBy: { baseOn: "asc" },
    }),
    db.attendanceDay.findMany({
      where: { employeeId, leave: { in: ["paid_leave", "half_paid_leave"] } },
      select: { employeeId: true, workDate: true, leave: true },
    }),
  ]);
  const records = new Map(
    ids.map((id) => [id, { grants: [] as ReturnType<typeof grantValue>[], uses: [] as PaidUse[] }]),
  );
  for (const row of rows) records.get(row.employeeId)!.grants.push(grantValue(row));
  for (const day of days)
    records
      .get(day.employeeId)!
      .uses.push({ date: fromDbDate(day.workDate), days: paidDays(day.leave) });
  return records;
}

export async function leaveRecords(db: Db, employeeId: string) {
  return (await leaveRecordsByEmployee(db, [employeeId])).get(employeeId)!;
}

export async function assertLeaveAvailable(db: Db, employeeId: string, use: PaidUse) {
  const { grants, uses } = await leaveRecords(db, employeeId);
  const today = todayInJapan();
  const before = leaveBalance(grants, uses, today);
  const after = leaveBalance(grants, [...uses.filter((u) => u.date !== use.date), use], today);
  assertNoNewShortage(before, after);
}

export function assertNoNewShortage(
  before: ReturnType<typeof leaveBalance>,
  after: ReturnType<typeof leaveBalance>,
) {
  const missing = after.shortages.find(
    (s) => s.days > (before.shortages.find((b) => b.date === s.date)?.days ?? 0),
  );
  if (missing)
    throw new SettingsError(missing.date + " の有給休暇が " + missing.days + " 日不足します");
}
