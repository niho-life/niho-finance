import { describe, it, expect } from "vitest";
import {
  statutoryLeave,
  openingStatutoryDays,
  leaveExpiry,
  leaveBalance,
  leaveDayMinutes,
  hourlyLimitExceeded,
  proposeLeave,
  fiveDayPeriods,
  leaveAttendance,
  paidDays,
  type PaidGrant,
} from "@niho-finance/payroll/attendance";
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
const today = "2026-12-31" as const;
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
      proposeLeave({
        ...input,
        today: "2024-04-01",
        monthDay: "04-01",
        granted: [grant("2024-04-01", 0)],
      }).baseOn,
    ).toBe("2025-04-01");
  });
  it("前倒しと分割の到達日から次の回を数える", () => {
    const input = {
      hiredOn: "2026-01-01" as const,
      today,
      weekdays: 5,
      weeklyMinutes: 2400,
      monthDay: null,
    };
    expect(proposeLeave({ ...input, granted: [grant(input.hiredOn)] })).toMatchObject({
      baseOn: "2027-01-01",
      round: 2,
      days: 11,
    });
    const granted = [grant("2026-03-01", 6), grant("2026-02-01", 4)];
    expect(proposeLeave({ ...input, granted })).toMatchObject({
      baseOn: "2027-03-01",
      from: "2026-03-01",
    });
    expect(proposeLeave({ ...input, granted, monthDay: "04-01", today: "2026-03-31" }).baseOn).toBe(
      "2026-04-01",
    );
    expect(proposeLeave({ ...input, granted: granted.slice(0, 1) }).baseOn).toBe("2026-07-01");
    expect(proposeLeave({ ...input, granted: [grant("2026-07-01", 1)] }).round).toBe(2);
  });
  it("導入日の回数と所定労働で法定日数を決め、合計を上限にする", () => {
    const input = {
      hiredOn: "2024-01-01" as const,
      monthDay: null,
      weekdays: 4,
      weeklyMinutes: 1440,
      granted: [],
    };
    expect(openingStatutoryDays(input, "2026-07-01", 15)).toBe(9);
    expect(openingStatutoryDays({ ...input, weeklyMinutes: 1800 }, "2026-07-01", 15)).toBe(12);
    expect(openingStatutoryDays(input, "2026-07-01", 5.5)).toBe(5.5);
    expect(openingStatutoryDays({ ...input, monthDay: "04-01" }, "2026-04-01", 15)).toBe(9);
  });
  it("導入時は最新の付与だけを対象にし、付与なしは除く", () => {
    const grants = [
      grant("2025-01-01", 12, { source: "opening" }),
      grant("2026-01-01", 10, { source: "opening", statutoryDays: null }),
      grant("2026-07-01", 0, { statutoryDays: 11 }),
    ];
    expect(fiveDayPeriods(grants, [], today)).toMatchObject([{ start: "2026-01-01", check: true }]);
    expect(leaveBalance(grants, [], today).remaining).toBe(22);
    const future = "2027-01-01" as const;
    const uses = [{ date: future, days: 0.5 }];
    expect(leaveBalance(grants, uses, today).remaining).toBe(22);
    expect(leaveBalance(grants, uses, today, future).remaining).toBe(21.5);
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
    const part = { source: "manual" as const, advance: true };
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

it("所定の端数を切り上げ、時間の残りだけを新しい所定に換算する", () => {
  expect(leaveDayMinutes({ startMinutes: 540, endMinutes: 1051, breakMinutes: 60 })).toBe(480);
  const grants = [grant("2026-04-01", 4, { dayMinutes: 480 })];
  const uses = [{ date: "2026-06-01" as const, days: 0, minutes: 240, dayMinutes: 480 }];
  expect(leaveBalance(grants, uses, today)).toMatchObject({ remaining: 3, remainingMinutes: 240 });
  expect(leaveBalance(grants, uses, today, today, 420)).toMatchObject({
    remaining: 3,
    remainingMinutes: 240,
  });
  expect(leaveBalance(grants, uses, today, today, 360)).toMatchObject({
    remaining: 3,
    remainingMinutes: 180,
  });
  expect(leaveBalance(grants, [...uses, { date: "2026-07-01", days: 0.5 }], today)).toMatchObject({
    remaining: 3,
    remainingMinutes: 0,
  });
  expect(fiveDayPeriods([grant("2026-04-01")], uses, today)[0]?.taken).toBe(0);
});

it("繰越分を含めて年 5 日まで、応当日から再び数える", () => {
  const grants = [grant("2025-04-01"), grant("2026-04-01")];
  const uses = Array.from({ length: 5 }, (_, i) => ({
    date: ("2026-04-0" + (i + 1)) as CalendarDate,
    days: 0,
    minutes: 480,
  }));
  expect(hourlyLimitExceeded(grants, uses, 480)).toBe(false);
  expect(
    hourlyLimitExceeded(grants, [...uses, { date: "2027-03-31", days: 0, minutes: 60 }], 480),
  ).toBe(true);
  expect(
    hourlyLimitExceeded(grants, [...uses, { date: "2027-04-01", days: 0, minutes: 60 }], 480),
  ).toBe(false);
});

it("追加の付与では年の起点を動かさず、付与の取消で増えた超過だけを見る", () => {
  const extra = { ...grant("2026-10-01", 1), source: "manual" as const, statutoryDays: null };
  const uses = [
    ...Array.from({ length: 5 }, (_, i) => ({
      date: ("2026-04-0" + (i + 1)) as CalendarDate,
      days: 0,
      minutes: 480,
    })),
    { date: "2026-10-02" as const, days: 0, minutes: 60 },
  ];
  expect(hourlyLimitExceeded([grant("2026-04-01"), extra], uses, 480)).toBe(true);
  const grants = [grant("2026-04-01"), grant("2026-10-01")];
  expect(hourlyLimitExceeded(grants, uses, 480)).toBe(false);
  expect(hourlyLimitExceeded(grants.slice(0, 1), uses, 480, { grants, uses })).toBe(true);
  const over = { grants: grants.slice(0, 1), uses };
  const next = { date: "2027-04-01" as const, days: 0, minutes: 60 };
  expect(hourlyLimitExceeded(over.grants, [...uses, next], 480, over)).toBe(false);
});

it("半日で割り切れない時間は切り上げ、使えない端数を残さない", () => {
  const odd = [{ ...grant("2026-04-01", 1), dayMinutes: 420 }];
  const half = { date: "2026-04-02" as const, days: 0.5 };
  const hour = { date: "2026-04-03" as const, days: 0, minutes: 60, dayMinutes: 420 };
  const day = "2026-04-30";
  expect(leaveBalance(odd, [half, hour], day, day, 420)).toMatchObject({
    remaining: 0,
    remainingMinutes: 180,
  });
  const rest = { ...hour, date: "2026-04-04" as const, minutes: 180 };
  expect(leaveBalance(odd, [half, hour, rest], day, day, 420)).toMatchObject({
    remaining: 0,
    remainingMinutes: 0,
    shortages: [],
  });
});

it("時間単位も古い付与から使い、期限を過ぎた分は不足にする", () => {
  const grants = [grant("2024-01-01", 1), grant("2025-01-01", 1)];
  const uses = [
    { date: "2025-12-30" as const, days: 0, minutes: 360 },
    { date: "2025-12-31" as const, days: 0, minutes: 240 },
    { date: today, days: 1 },
  ];
  const result = leaveBalance(grants, uses, today);
  expect(result.history[1]?.allocations).toEqual([
    { baseOn: "2024-01-01", days: 0, minutes: 120 },
    { baseOn: "2025-01-01", days: 0, minutes: 120 },
  ]);
  expect(result.shortages).toMatchObject([{ date: today, days: 0, minutes: 120 }]);
  expect(result.remainingMinutes).toBe(0);
});

it("半日と時間の併用で半日分は所定変更の換算から外す", () => {
  const grants = [grant("2026-04-01", 3.5, { dayMinutes: 420 })];
  const uses = [{ date: today, days: 0, minutes: 120, dayMinutes: 420 }];
  expect(leaveBalance(grants, uses, today)).toMatchObject({
    remaining: 2.5,
    remainingMinutes: 300,
  });
  expect(leaveBalance(grants, uses, today, today, 360)).toMatchObject({
    remaining: 2.5,
    remainingMinutes: 300,
  });
});
