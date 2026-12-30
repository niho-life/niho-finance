import { expect, it, vi } from "vitest";
import type { Db } from "../src/audit";
import { paidLeaveWork } from "../src/paid-leave";

it("要対応では付与・取得を全員分まとめて読み、出勤率を読まない", async () => {
  const employees = ["one", "two"].map((id) => ({
    id,
    name: id,
    hiredOn: new Date("2026-01-01"),
    leftOn: null,
    isActive: true,
    workTerms: null,
  }));
  const grants = vi.fn().mockResolvedValue([
    {
      employeeId: "one",
      id: "first",
      baseOn: new Date("2026-01-01"),
      expiresOn: new Date("2027-12-31"),
      days: 10,
      statutoryDays: 10,
      source: "manual",
      openingUsed: 0,
      advance: false,
      memo: null,
    },
  ]);
  const uses = vi
    .fn()
    .mockResolvedValue([
      { employeeId: "two", workDate: new Date("2026-10-01"), leave: "half_paid_leave" },
    ]);
  const db = {
    company: {
      findFirst: vi.fn().mockResolvedValue({ paidLeaveEnabled: true, paidLeaveMonthDay: null }),
    },
    employee: { findMany: vi.fn().mockResolvedValue(employees) },
    payrollSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    leaveGrant: { findMany: grants },
    leaveRequest: { findMany: vi.fn().mockResolvedValue([]) },
    attendanceDay: { findMany: uses },
  } as unknown as Db;
  const result = await paidLeaveWork(db, "2026-12-31");
  expect(grants).toHaveBeenCalledOnce();
  expect(uses).toHaveBeenCalledOnce();
  expect(result).toMatchObject({
    waiting: 1,
    rows: [
      { remaining: 10, due: false, proposal: { baseOn: "2027-01-01" } },
      { remaining: 0, due: true, shortages: [{ days: 0.5 }] },
    ],
  });
});
