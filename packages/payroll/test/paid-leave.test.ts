import { describe, it, expect } from "vitest";
import {
  statutoryLeave,
  leaveExpiry,
  leaveBalance,
  proposeLeave,
  fiveDayPeriods,
  leaveAttendance,
  paidDays,
  type PaidGrant,
} from "../src";
import type { CalendarDate } from "@niho-finance/ledger";

const grant = (baseOn: CalendarDate, days = 10, extra: Partial<PaidGrant> = {}): PaidGrant => ({
  baseOn,
  days,
  statutoryDays: days,
  openingUsed: 0,
  expiresOn: leaveExpiry(baseOn),
  source: "statutory",
  ...extra,
});
const today = "2026-12-31";
describe("有給休暇", () => {
  it("全列・比例付与・週 30 時間", () => {
    const rows = [
      [1, 2, 2, 2, 3, 3, 3],
      [3, 4, 4, 5, 6, 6, 7],
      [5, 6, 6, 8, 9, 10, 11],
      [7, 8, 9, 10, 12, 13, 15],
      [10, 11, 12, 14, 16, 18, 20],
    ];
    rows.forEach((row, i) =>
      row.forEach((days, j) => {
        expect(statutoryLeave(j + 1, i + 1, 0)).toBe(days);
        expect(statutoryLeave(j + 1, 1, 0, [48, 73, 121, 169, 217][i])).toBe(days);
        expect(statutoryLeave(j + 1, 1, 0, [72, 120, 168, 216, 300][i])).toBe(days);
        expect(statutoryLeave(j + 1, 4, 1800)).toBe(rows[4]![j]);
      }),
    );
    expect(statutoryLeave(9, 5, 0)).toBe(20);
  });
  it("月末・全員同じ日・未付与の年", () => {
    const input = {
      hiredOn: "2023-08-31" as const,
      today: "2024-02-01" as const,
      monthDay: null,
      weekdays: 5,
      weeklyMinutes: 2400,
      granted: [],
    };
    expect(proposeLeave(input).baseOn).toBe("2024-02-29");
    expect(proposeLeave({ ...input, today })).toMatchObject({
      baseOn: "2026-02-28",
      round: 3,
      days: 12,
    });
    expect(proposeLeave({ ...input, today: "2024-04-01", monthDay: "04-01" })).toMatchObject({
      baseOn: "2024-04-01",
      round: 2,
    });
    expect(
      proposeLeave({ ...input, today: "2024-04-01", monthDay: "04-01", granted: ["2024-04-01"] })
        .baseOn,
    ).toBe("2025-04-01");
  });
  it("古い付与、期限当日、半日と不足", () => {
    const older = grant("2024-01-01", 1.5);
    const newer = grant("2025-01-01", 1);
    const uses = [
      { date: "2026-01-01" as const, days: 1 },
      { date: "2025-12-31" as const, days: 1 },
      { date: "2025-12-30" as const, days: 1 },
    ];
    const result = leaveBalance([newer, older], uses, today);
    expect(result.history[1]?.allocations).toEqual([
      { baseOn: older.baseOn, days: 0.5 },
      { baseOn: newer.baseOn, days: 0.5 },
    ]);
    expect(result.shortages).toEqual([{ date: "2026-01-01", days: 0.5 }]);
    expect(leaveBalance([older], [], today).remaining).toBe(0);
    expect(leaveBalance([newer], [], today).expiring).toBe(1);
    expect(leaveBalance([older, newer], uses, today)).toEqual(result);
  });
  it("重なる 18 か月、繰越、半日、導入前の取得", () => {
    const grants = [
      grant("2025-04-01", 10, { openingUsed: 1, source: "opening", statutoryDays: null }),
      grant("2025-10-01"),
    ];
    const uses = [{ date: "2025-11-01" as const, days: 0.5 }];
    expect(fiveDayPeriods(grants, uses, today)).toMatchObject([
      { required: 7.5, taken: 1.5, check: true, status: "期限切れで不足", through: "2026-09-30" },
    ]);
    expect(leaveBalance(grants, uses, today).history[0]?.allocations[0]?.baseOn).toBe("2025-04-01");
    expect(paidDays("special_leave")).toBe(0);
  });
  it("分割前倒しの合計と会社独自の上乗せ", () => {
    const part = { source: "manual", advance: true };
    const grants = [
      grant("2026-01-01", 4, part),
      grant("2026-04-01", 6, part),
      grant("2026-05-01", 15, { statutoryDays: 7 }),
    ];
    expect(fiveDayPeriods(grants, [], today)).toMatchObject([
      { start: "2026-04-01", remaining: 5 },
    ]);
    expect(
      fiveDayPeriods(
        [grant("2026-01-01", 12, { source: "manual", statutoryDays: null })],
        [],
        today,
      ),
    ).toEqual([]);
  });
  it("締め済みの出勤、除外、記録なし", () => {
    const days = [1, 2, 3, 4, 5, 6].map((n) => ({
      date: ("2026-01-0" + n) as CalendarDate,
      workday: true,
      present: n <= 4,
      excluded: n === 6,
    }));
    expect(leaveAttendance("2026-01-01", "2026-01-07", days)).toEqual({
      complete: true,
      total: 5,
      present: 4,
      rate: 80,
    });
    expect(leaveAttendance("2026-01-01", "2026-01-08", days).complete).toBe(false);
  });
});
