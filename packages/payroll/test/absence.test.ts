import { describe, expect, it } from "vitest";
import {
  bonusLeaveExemption,
  coverageAfterLeave,
  monthlyLeaveExemption,
  type InsuranceAbsence,
} from "../src";

const childcare = (
  from: InsuranceAbsence["from"],
  through: InsuranceAbsence["through"],
  workedOn: InsuranceAbsence["workedOn"] = [],
): InsuranceAbsence => ({ kind: "childcare", from, through, workedOn });

describe("休業中の社会保険料", () => {
  it("月末終了までの各対象月だけを免除する", () => {
    const periods = [childcare("2028-06-10", "2029-03-31")];
    for (const month of [
      "2028-06",
      "2028-07",
      "2028-08",
      "2028-09",
      "2028-10",
      "2028-11",
      "2028-12",
      "2029-01",
      "2029-02",
      "2029-03",
    ] as const)
      expect(monthlyLeaveExemption(periods, month)).toBe(true);
    expect(monthlyLeaveExemption(periods, "2028-05")).toBe(false);
    expect(monthlyLeaveExemption(periods, "2029-04")).toBe(false);
  });

  it("同月の14日は分割した休業を合計し、就業日を除く", () => {
    expect(monthlyLeaveExemption([childcare("2028-06-01", "2028-06-14")], "2028-06")).toBe(true);
    const intervals = [
      childcare("2028-06-01", "2028-06-08", ["2028-06-04"]),
      childcare("2028-06-12", "2028-06-18"),
    ];
    expect(monthlyLeaveExemption(intervals, "2028-06")).toBe(true);
    expect(
      monthlyLeaveExemption([childcare("2028-06-01", "2028-06-14", ["2028-06-07"])], "2028-06"),
    ).toBe(false);
  });

  it("賞与は月末を含む1か月超の育児休業だけを免除する", () => {
    expect(bonusLeaveExemption([childcare("2028-06-01", "2028-06-30")], "2028-06")).toBe(false);
    const long = childcare("2028-06-01", "2028-07-01");
    expect(bonusLeaveExemption([long], "2028-06")).toBe(true);
    expect(bonusLeaveExemption([long], "2028-07")).toBe(false);
    expect(bonusLeaveExemption([childcare("2028-01-31", "2028-02-29")], "2028-02")).toBe(false);
    expect(bonusLeaveExemption([childcare("2028-01-31", "2028-03-01")], "2028-02")).toBe(true);
    expect(bonusLeaveExemption([{ ...long, kind: "caregiving" }], "2028-06")).toBe(false);
    expect(
      bonusLeaveExemption(
        [{ ...childcare("2028-06-25", "2028-07-01"), kind: "maternity" }],
        "2028-06",
      ),
    ).toBe(true);
  });

  it("雇用保険の資格は免除で変わらない", () => {
    expect(
      coverageAfterLeave({ health: true, care: true, pension: true, employment: true }, true),
    ).toEqual({ health: false, care: false, pension: false, employment: true });
  });
});
