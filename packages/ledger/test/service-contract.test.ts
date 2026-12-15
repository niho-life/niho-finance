import { describe, expect, it } from "vitest";
import {
  continuesServiceContract,
  invalidServicePaymentRule,
  serviceMonthlySchedule,
  serviceNoticeDates,
  servicePaymentDates,
  serviceWithholdingKind,
} from "../src";

describe("service contract dates and fee types", () => {
  it("plans six month-end receipts, each payable at the following month end", () => {
    const rows = serviceMonthlySchedule(
      "2028-07-01",
      "2028-12-31",
      { closingDay: 31, dueMonths: 1, dueDay: 31 },
      true,
    );
    expect(rows.map(({ receivedOn, dueOn }) => [receivedOn, dueOn])).toEqual([
      ["2028-07-31", "2028-08-31"],
      ["2028-08-31", "2028-09-30"],
      ["2028-09-30", "2028-10-31"],
      ["2028-10-31", "2028-11-30"],
      ["2028-11-30", "2028-12-31"],
      ["2028-12-31", "2029-01-31"],
    ]);
  });

  it("counts the receipt day as day one and checks an irregular delivery after cutoff", () => {
    const terms = { closingDay: 31, dueMonths: 1, dueDay: 31 };
    expect(servicePaymentDates("2027-01-31", { ...terms, dueMonths: 2 }, true)).toMatchObject({
      day: 60,
      valid: true,
    });
    expect(servicePaymentDates("2027-01-30", { ...terms, dueMonths: 2 }, true)).toMatchObject({
      day: 61,
      valid: false,
    });
    expect(invalidServicePaymentRule("2027-01-01", "2027-03-31", terms, true)).toMatchObject({
      day: 61,
      valid: false,
    });
    expect(invalidServicePaymentRule("2027-01-01", "2027-03-31", terms, false)).toBeNull();
  });

  it("starts the notice clock at six months, including a qualifying renewal", () => {
    expect(serviceNoticeDates("2028-07-01", "2028-11-30")).toBeNull();
    expect(continuesServiceContract("2028-11-30", "2028-12-01")).toBe(true);
    expect(continuesServiceContract("2028-11-30", "2029-01-01")).toBe(false);
    expect(serviceNoticeDates("2028-07-01", "2028-12-31")).toEqual({
      decideOn: "2028-11-16",
      noticeBy: "2028-12-01",
    });
    expect(serviceNoticeDates("2028-12-01", "2028-12-31")).toBeNull();
  });

  it.each([
    [true, "creative", "creative"],
    [true, "professional", "professional"],
    [true, "judicial_scrivener", "judicial_scrivener"],
    [true, "none", "none"],
    [false, "creative", "none"],
    [true, "unknown", "unknown"],
  ] as const)("selects the eligible withholding rule for %s, %s", (individual, kind, expected) => {
    expect(serviceWithholdingKind(individual, kind)).toBe(expected);
  });
});
