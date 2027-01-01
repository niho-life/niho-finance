// Requires features: hours
import { expect, it } from "vitest";
import {
  parseHours,
  formatHours,
  hourDifference,
  monthlyLabour,
  rateForMonth,
  labourCost,
  isHourTarget,
} from "../src/hours-math";
import { canReviewHours, canWriteHours, canSetHourRate } from "../src/users";

it.each([
  ["1:30", 90],
  ["1.5", 90],
  ["2", 120],
  ["0:45", 45],
  ["１：３０", 90],
  ["0.025", 2],
  ["1.008", 60],
  ["", 0],
  ["0", 0],
  ["24:00", 1440],
  ["1:75", null],
  ["-1", null],
  ["24.001", null],
  ["24:01", null],
  ["1e2", null],
] as const)("時間 %s", (value, expected) => expect(parseHours(value)).toBe(expected));
it("差と残りの分", () => {
  expect(formatHours(90)).toBe("1:30");
  expect(hourDifference(480, 390)).toEqual({ difference: 90, remaining: 90 });
  expect(hourDifference(480, 510)).toEqual({ difference: -30, remaining: 0 });
});
it("月ごとに合算してから切り捨てる", () => {
  const rates = [
    { month: "2026-03", amount: 100n },
    { month: "2026-02", amount: 101n },
  ];
  expect(rateForMonth(rates, "2026-01")).toBeNull();
  expect(rateForMonth(rates, "2026-04")).toBe(100n);
  expect(labourCost(1, 101n)).toBe(1n);
  expect(
    monthlyLabour(
      ["01", "02", "02", "03"].map((m) => ({ dealId: "a", month: "2026-" + m, minutes: 1 })),
      rates,
    ).map((r) => r.cost),
  ).toEqual([null, 3n, 1n]);
});
it("明示指定を優先し、自動は受注済み・未完了", () => {
  expect(isHourTarget(null, true, false)).toBe(true);
  expect(isHourTarget(null, true, true)).toBe(false);
  expect(isHourTarget(null, false, false)).toBe(false);
  expect(isHourTarget(false, true, false)).toBe(false);
  expect(isHourTarget(true, false, true)).toBe(true);
});
it("本人・全員・単価の権限", () => {
  const staff = { role: "employee" as const, customerAccess: true, payrollAccess: true };
  expect(canWriteHours(staff)).toBe(true);
  expect(canWriteHours({ ...staff, payrollOnly: true })).toBe(false);
  expect(canReviewHours(staff)).toBe(false);
  expect(canWriteHours({ role: "viewer" })).toBe(false);
  expect(canSetHourRate({ ...staff, role: "accountant", customerAccess: false })).toBe(false);
  expect(canSetHourRate({ ...staff, role: "accountant", payrollAccess: false })).toBe(false);
  expect(canSetHourRate({ ...staff, role: "accountant" })).toBe(true);
});
