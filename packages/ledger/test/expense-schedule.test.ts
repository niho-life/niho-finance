import { describe, expect, it } from "vitest";
import {
  addMonthsClamped,
  expenseAllocation,
  expenseTaxGroups,
  STANDARD_TAX_RATE_RULES,
  prepaidAssetCode,
  prepaidTransfer,
  splitTaxInclusive,
  type CalendarDate,
  type ExpensePeriod,
} from "../src";

describe("期間按分", () => {
  it("控除割合の境で仕訳日を分け、月ごとの控除を保つ", () => {
    const period: ExpensePeriod = { startMonth: "2026-09-01", amount: 2200n, months: 2 };
    const tax = { accountingMethod: "tax_exclusive" as const, taxRules: STANDARD_TAX_RATE_RULES };
    const groups = expenseTaxGroups(period, "2026-10-31", 0, "purchase_10_ni", tax);
    expect(groups).toEqual([
      {
        date: "2026-09-30",
        taxCategoryCode: "purchase_10_ni",
        splits: [{ amount: 1020n, taxAmount: 100n, taxLineAmount: 80n }],
      },
      {
        date: "2026-10-31",
        taxCategoryCode: "purchase_10_ni",
        splits: [{ amount: 1030n, taxAmount: 100n, taxLineAmount: 70n }],
      },
    ]);
    expect(
      groups.flatMap((group) => group.splits).reduce((sum, split) => sum + split.taxLineAmount, 0n),
    ).toBe(150n);
    expect(expenseTaxGroups(period, "2026-10-31", 1, "purchase_10_ni", tax)).toEqual([groups[1]]);
    const inclusive = { ...tax, accountingMethod: "tax_inclusive" as const };
    expect(
      expenseTaxGroups(period, "2026-10-31", 0, "purchase_10_ni", inclusive).map(
        ({ date }) => date,
      ),
    ).toEqual(["2026-09-30", "2026-10-31"]);
    expect(
      expenseTaxGroups(period, "2026-10-31", 0, "purchase_10_ni", { ...inclusive, exempt: true }),
    ).toHaveLength(1);
    expect(expenseTaxGroups(period, "2026-10-31", 0, "na", tax)).toEqual([
      {
        date: "2026-10-31",
        taxCategoryCode: "na",
        splits: [{ amount: 2200n, taxAmount: 0n, taxLineAmount: 0n }],
      },
    ]);
  });

  it("保存した 1% は期間の外の月だけ 8% にし、保存した 8% は変えない", () => {
    const tax = { accountingMethod: "tax_exclusive" as const, taxRules: STANDARD_TAX_RATE_RULES };
    const codes = (startMonth: ExpensePeriod["startMonth"], date: CalendarDate, code: string) =>
      expenseTaxGroups({ startMonth, amount: 21_816n, months: 2 }, date, 0, code, tax).map(
        (group) => [group.date, group.taxCategoryCode],
      );
    expect(codes("2027-03-01", "2027-04-30", "purchase_1r")).toEqual([
      ["2027-03-31", "purchase_8r"],
      ["2027-04-30", "purchase_1r"],
    ]);
    expect(codes("2029-03-01", "2029-04-30", "purchase_1r")).toEqual([
      ["2029-03-31", "purchase_1r"],
      ["2029-04-30", "purchase_8r"],
    ]);
    expect(codes("2027-03-01", "2027-04-30", "purchase_8r")).toEqual([
      ["2027-04-30", "purchase_8r"],
    ]);
  });

  it("8% の月と 1% の月に分けても、月別の税額と合計が合う", () => {
    const groups = expenseTaxGroups(
      { startMonth: "2027-03-01", amount: 21_817n, months: 2 },
      "2027-04-30",
      0,
      "purchase_1r",
      { accountingMethod: "tax_exclusive", taxRules: STANDARD_TAX_RATE_RULES },
    );
    const months = groups.flatMap(({ splits }) => splits);
    expect(months.map((split) => [split.amount + split.taxLineAmount, split.taxAmount])).toEqual([
      [10_908n, 808n],
      [10_909n, 108n],
    ]);
  });

  it("同じ税率でまとめても月別の端数を保つ", () => {
    const period: ExpensePeriod = { startMonth: "2022-04-01", amount: 22n, months: 2 };
    const tax = { accountingMethod: "tax_exclusive" as const, taxRules: STANDARD_TAX_RATE_RULES };
    const groups = expenseTaxGroups(period, "2022-06-30", 0, "purchase_10", tax);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.date).toBe("2022-06-30");
    expect(groups[0]?.splits.map((split) => split.taxLineAmount)).toEqual([1n, 1n]);
    expect(
      expenseTaxGroups(
        { ...period, amount: 21n },
        "2022-05-31",
        0,
        "purchase_10",
        tax,
      )[0]?.splits.map((split) => split.taxLineAmount),
    ).toEqual([0n, 1n]);
  });

  it("控除割合が同じでも税率が変われば仕訳日を分ける", () => {
    const rule = { taxCategoryCode: "purchase_10", deductiblePercent: 100, enabled: true };
    const groups = expenseTaxGroups(
      { startMonth: "2022-04-01", amount: 2200n, months: 2 },
      "2022-05-31",
      0,
      "purchase_10",
      {
        accountingMethod: "tax_exclusive",
        taxRules: [
          { ...rule, ratePercent: 8, effectiveFrom: "2022-04-01", effectiveTo: "2022-04-30" },
          { ...rule, ratePercent: 10, effectiveFrom: "2022-05-01", effectiveTo: null },
        ],
      },
    );
    expect(groups.map((group) => group.date)).toEqual(["2022-04-30", "2022-05-31"]);
  });

  it.each([2, 12, 13, 120])("端数と最終月 %i", (months) => {
    const period: ExpensePeriod = { amount: 2n ** 53n + 1n, startMonth: "2022-04-01", months };
    let posted = 0n;
    for (let i = 0; i < months; i++) {
      const date = addMonthsClamped(period.startMonth, i);
      const row = expenseAllocation(period, date, posted);
      expect(row.amount).toBeGreaterThan(0n);
      posted += row.amount;
      expect(posted).toBe((period.amount * BigInt(i + 1)) / BigInt(months));
    }
    expect(posted).toBe(period.amount);
  });
  it("未計上月をまとめて計上する", () => {
    const period: ExpensePeriod = { amount: 101n, startMonth: "2022-04-01", months: 3 };
    expect(expenseAllocation(period, "2022-03-31", 0n).amount).toBe(0n);
    expect(expenseAllocation(period, "2022-05-31", 0n).amount).toBe(67n);
    expect(expenseAllocation(period, "2022-06-30", 67n).amount).toBe(34n);
    expect(expenseAllocation(period, "2022-07-31", 101n).amount).toBe(0n);
  });
  it("支払月からの期間と翌期の振替", () => {
    expect(prepaidAssetCode("2022-04-01", "2022-04-01", 12, false)).toBe("1300");
    expect(prepaidAssetCode("2022-04-01", "2022-05-01", 12, false)).toBe("1800");
    expect(prepaidAssetCode("2022-04-01", "2022-04-01", 2, true)).toBe("1800");
    const period: ExpensePeriod = { amount: 36001n, startMonth: "2022-04-01", months: 36 };
    expect(prepaidTransfer(period, "2023-03-31", 12000n, 0n)).toBe(12000n);
    expect(prepaidTransfer(period, "2024-03-31", 24000n, 0n)).toBe(12001n);
    expect(prepaidTransfer(period, "2024-03-31", 24000n, 12001n)).toBe(0n);
  });
  it("月ごとの税額は支払額の税額を分割せず計上日の税率で計算する", () => {
    const period: ExpensePeriod = { amount: 2200n, startMonth: "2023-09-01", months: 2 };
    const options = {
      accountingMethod: "tax_exclusive" as const,
      taxRules: [
        {
          taxCategoryCode: "purchase_10_ni",
          ratePercent: 10,
          effectiveFrom: "2023-10-01" as const,
          effectiveTo: null,
          deductiblePercent: 80,
          enabled: true,
        },
      ],
    };
    const amount = expenseAllocation(period, "2023-10-31", 1100n).amount;
    expect(splitTaxInclusive(amount, "purchase_10_ni", "2023-10-31", options)).toMatchObject({
      amount: 1020n,
      taxAmount: 100n,
      taxLineAmount: 80n,
    });
    expect(() => splitTaxInclusive(amount, "purchase_10_ni", "2023-09-30", options)).toThrow();
  });
});
