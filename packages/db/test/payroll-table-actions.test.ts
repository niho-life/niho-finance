import { describe, expect, it } from "vitest";
import { payrollTableActionItems } from "../src/payroll-table-actions";

describe("payroll table reminders", () => {
  it("uses a 30 day window for the health and employment rates", () => {
    const names = (date: Parameters<typeof payrollTableActionItems>[0]) =>
      payrollTableActionItems(date).map(({ key }) => key);
    expect(names("2027-01-29")).toEqual([]);
    expect(names("2027-01-30")).toEqual(["payroll_table:health:2027-03"]);
    expect(names("2027-03-02")).toContain("payroll_table:employment:2027-04");
  });

  it("alerts for the unpublished year-end table within 30 days of preparation", () => {
    expect(payrollTableActionItems("2027-10-01").some((row) => row.key.includes("year-end"))).toBe(
      false,
    );
    expect(
      payrollTableActionItems("2027-10-02").some(
        (row) => row.key === "payroll_table:year-end:2027",
      ),
    ).toBe(true);
  });
});
