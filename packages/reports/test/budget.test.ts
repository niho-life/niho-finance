import { describe, expect, it } from "vitest";
import { buildBudgetComparison, buildMonthlyTrend, freezeBudgetAmounts } from "../src";
import { BOOK, FY1_YEAR } from "./fixtures/book";

describe("budget comparison", () => {
  it("freezes the profit month and preserves the segment and account", () => {
    const rows = freezeBudgetAmounts(BOOK, FY1_YEAR, [
      {
        key: "example",
        name: "架空の契約",
        cashMonth: "2027-02",
        profitMonth: "2027-01",
        amount: 100n,
        profit: 100n,
        accountId: "acc:4040",
        segmentId: "seg:contract",
        assumptionId: "line",
      },
    ]);
    expect(rows).toEqual([
      { month: "2027-01", amount: 100n, accountId: "acc:4040", segmentId: "seg:contract" },
    ]);
  });

  it("limits the month preset to the selected month", () => {
    const period = {
      ...FY1_YEAR,
      preset: "month" as const,
      from: "2026-12-01" as const,
      to: "2026-12-31" as const,
    };
    const report = buildBudgetComparison(BOOK, period, [
      { month: "2026-12", accountId: "acc:4040", segmentId: "seg:contract", amount: 310_000n },
      { month: "2027-01", accountId: "acc:4040", segmentId: "seg:contract", amount: 99_000n },
    ]);
    const trend = buildMonthlyTrend(BOOK, { ...period, preset: "custom" });
    expect(report.columns.map(({ key }) => key)).toEqual(["2026-12"]);
    expect(report.sales.total.budget).toBe(310_000n);
    expect(report.operating.total.actual).toBe(trend.subtotals.operatingIncome.at(-1));
  });

  it("uses monthly income amounts and applies the segment to both budget and actuals", () => {
    const period = { ...FY1_YEAR, segmentId: "seg:contract" };
    const report = buildBudgetComparison(BOOK, period, [
      { month: "2026-12", accountId: "acc:4040", segmentId: "seg:contract", amount: 310_000n },
      { month: "2026-12", accountId: "acc:4040", segmentId: "seg:platform", amount: 99_000n },
    ]);
    const trend = buildMonthlyTrend(BOOK, period);
    expect(report.operating.months.map((month) => month.actual)).toEqual(
      trend.subtotals.operatingIncome.slice(0, -1),
    );
    expect(report.operating.total.actual).toBe(trend.subtotals.operatingIncome.at(-1));
    expect(report.sales.total.budget).toBe(310_000n);
    expect(report.sales.total.difference).toBe(report.sales.total.actual - 310_000n);
  });
});
