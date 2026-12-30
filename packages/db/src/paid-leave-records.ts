import { leaveBalance, paidDays, type PaidUse } from "@niho-finance/payroll";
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

export async function leaveRecords(db: Db, employeeId: string) {
  const [rows, days] = await Promise.all([
    db.leaveGrant.findMany({
      where: { employeeId, cancelledAt: null },
      orderBy: { baseOn: "asc" },
    }),
    db.attendanceDay.findMany({
      where: { employeeId, leave: { in: ["paid_leave", "half_paid_leave"] } },
      select: { workDate: true, leave: true },
    }),
  ]);
  const grants = rows.map((g) => ({
    id: g.id,
    baseOn: fromDbDate(g.baseOn),
    expiresOn: fromDbDate(g.expiresOn),
    days: g.days,
    statutoryDays: g.statutoryDays,
    source: g.source,
    openingUsed: g.openingUsed,
    advance: g.advance,
    memo: g.memo,
  }));
  const uses = days.map((d) => ({ date: fromDbDate(d.workDate), days: paidDays(d.leave) }));
  return { grants, uses };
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
