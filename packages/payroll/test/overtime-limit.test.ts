import { expect, it } from "vitest";
import { overtimeLimits, shiftYearMonth } from "@niho-finance/payroll/attendance";

const month = "2026-10";
const limits = {
  overtimeStartMonth: 4,
  overtimeMonthlyLimitMinutes: 2700,
  overtimeYearlyLimitMinutes: 21600,
  overtimeSpecialClause: false,
};
function check(values: number[], holidayMinutes = 0, special = false) {
  const history = values.map((overtimeMinutes, index) => ({
    month: shiftYearMonth(month, -index),
    overtimeMinutes,
    holidayMinutes: index === 0 ? holidayMinutes : 0,
  }));
  return overtimeLimits(month, history, {
    ...limits,
    overtimeSpecialClause: special,
    overtimeMonthlyLimitMinutes: special ? 5999 : 2700,
  });
}

it("月 45 時間、年 360 時間の 8 割・上限・超過", () => {
  expect(check([2159])).toEqual([]);
  expect(check([2160])).toMatchObject([{ kind: "monthly", state: "near" }]);
  expect(check([2700])).toMatchObject([{ kind: "monthly", state: "near" }]);
  expect(check([2701])).toMatchObject([{ kind: "monthly", state: "over" }]);
  const year = [3600, 3600, 3600, 3600, 3600, 3600, 0, 5000];
  expect(check(year).find((row) => row.kind === "yearly")).toMatchObject({
    minutes: 21600,
    state: "near",
  });
  expect(check([3601, ...year.slice(1)])).toContainEqual({
    kind: "yearly",
    state: "over",
    minutes: 21601,
    limit: 21600,
  });
});

it("月 100 時間未満と直近 2〜6 か月平均 80 時間以内", () => {
  for (const special of [true, false]) {
    expect(check([2700], 3299, special)).toContainEqual({
      kind: "combined",
      state: "near",
      minutes: 5999,
      limit: 6000,
    });
    expect(check([2700], 3300, special)).toContainEqual({
      kind: "combined",
      state: "over",
      minutes: 6000,
      limit: 6000,
    });
    for (let months = 2; months <= 6; months++) {
      const values = Array<number>(months).fill(4800);
      expect(check(values, 0, special)).toContainEqual({
        kind: "average",
        state: "near",
        minutes: 4800,
        limit: 4800,
        months,
      });
      expect(check(values, 1, special)).toContainEqual({
        kind: "average",
        state: "over",
        minutes: 4800 + 1 / months,
        limit: 4800,
        months,
      });
    }
  }
});

it("45 時間超は 5・6 回で注意、7 回で超過。年の起点より前は回数から外す", () => {
  const history = Array<number>(8).fill(2701);
  for (const count of [5, 6, 7]) {
    const values = history.map((n, i) => (i < count || i === 7 ? n : 2700));
    expect(check(values, 0, true)).toContainEqual({
      kind: "monthsOver45",
      state: count > 6 ? "over" : "near",
      minutes: count,
      limit: 6,
    });
  }
  expect(check(history, 0, false).some((row) => row.kind === "monthsOver45")).toBe(false);
});
