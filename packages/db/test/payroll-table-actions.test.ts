import { describe, expect, it } from "vitest";
import { payrollTableActionItems } from "../src/payroll-table-actions";

const insurance = { kenpoPrefecture: "14", employmentInsuranceBusiness: "general" } as const;

describe("payroll table reminders", () => {
  it("links to settings when either choice is missing", () => {
    expect(
      payrollTableActionItems("2026-11-01", { ...insurance, kenpoPrefecture: null }, true),
    ).toMatchObject([
      {
        title: "健康保険の支部と雇用保険の業種を選んでください",
        label: "給与の設定を開く",
        href: "/payroll/settings",
      },
    ]);
  });

  it("does not ask a company without employees for the settings", () => {
    expect(
      payrollTableActionItems(
        "2026-11-01",
        { kenpoPrefecture: null, employmentInsuranceBusiness: null },
        false,
      ),
    ).toEqual([]);
  });

  it("uses a 30 day window for the health and employment rates", () => {
    const names = (date: Parameters<typeof payrollTableActionItems>[0]) =>
      payrollTableActionItems(date, insurance, true).map(({ key }) => key);
    expect(names("2027-01-29")).toEqual([]);
    expect(names("2027-01-30")).toEqual(["payroll_table:health:2027-03"]);
    expect(names("2027-03-02")).toContain("payroll_table:employment:2027-04");
  });

  it("alerts for the unpublished year-end table within 30 days of preparation", () => {
    expect(
      payrollTableActionItems("2027-10-01", insurance, true).some((row) =>
        row.key.includes("year-end"),
      ),
    ).toBe(false);
    expect(
      payrollTableActionItems("2027-10-02", insurance, true).some(
        (row) => row.key === "payroll_table:year-end:2027",
      ),
    ).toBe(true);
  });
});
