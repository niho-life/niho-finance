import { describe, expect, it } from "vitest";
import {
  allowsSmallPurchaseException,
  assessConsumptionTax,
  bookOnlyPurchaseProblem,
  exclusiveTaxAmount,
  exclusiveToInclusive,
  inclusiveTaxAmount,
  resolveTaxRule,
  isFoodTaxCategory,
  STANDARD_TAX_RATE_RULES,
  sumByRateWithSingleRounding,
  TAX_CATEGORIES,
  TAX_CATEGORY_CODES,
  type TaxRateRule,
} from "../src";

describe("consumption tax arithmetic", () => {
  it("inclusive tax = amount × rate ÷ (100 + rate), truncated", () => {
    expect(inclusiveTaxAmount(1_100n, 10)).toBe(100n);
    expect(inclusiveTaxAmount(1_080n, 8)).toBe(80n);
    expect(inclusiveTaxAmount(1_000n, 10)).toBe(90n); // 90.90…
    expect(inclusiveTaxAmount(396n, 10)).toBe(36n);
    expect(inclusiveTaxAmount(99n, 8)).toBe(7n); // 7.33…
    expect(inclusiveTaxAmount(1_000n, 0)).toBe(0n);
    expect(inclusiveTaxAmount(-1_100n, 10)).toBe(-100n);
    expect(() => inclusiveTaxAmount(100n, 8.5)).toThrow(/INVALID_TAX_RATE/);
    expect(() => inclusiveTaxAmount(100n, -1)).toThrow(/INVALID_TAX_RATE/);
  });

  it("exclusive amounts", () => {
    expect(exclusiveTaxAmount(1_000n, 10)).toBe(100n);
    expect(exclusiveTaxAmount(999n, 8)).toBe(79n); // 79.92
    expect(exclusiveToInclusive(1_000n, 10)).toBe(1_100n);
    expect(exclusiveToInclusive(999n, 8)).toBe(1_078n);
  });

  it("invoices round once per rate", () => {
    const lines = [
      { amount: 1_000n, ratePercent: 10 },
      { amount: 1_000n, ratePercent: 10 },
      { amount: 1_000n, ratePercent: 10 },
      { amount: 540n, ratePercent: 8 },
    ];
    expect(sumByRateWithSingleRounding(lines)).toEqual([
      {
        ratePercent: 10,
        lineCount: 3,
        amount: 3_000n,
        taxAmount: 272n,
        amountInclusive: 3_000n,
        amountExclusive: 2_728n,
      },
      {
        ratePercent: 8,
        lineCount: 1,
        amount: 540n,
        taxAmount: 40n,
        amountInclusive: 540n,
        amountExclusive: 500n,
      },
    ]);
    // per-line rounding would give 90 × 3 = 270
    expect(
      lines.slice(0, 3).reduce((t, l) => t + inclusiveTaxAmount(l.amount, l.ratePercent), 0n),
    ).toBe(270n);
  });
});

describe("tax rate rules", () => {
  const rule = (code: string, date: string) =>
    resolveTaxRule(code, date as never, STANDARD_TAX_RATE_RULES);

  it("has a rule for every standard tax category code", () => {
    for (const code of TAX_CATEGORY_CODES) {
      const first = isFoodTaxCategory(code) ? "2027-04-01" : "2026-11-02";
      expect(rule(code, first), code).toBeDefined();
    }
    expect(TAX_CATEGORIES.map((category) => category.code)).toEqual([...TAX_CATEGORY_CODES]);
  });

  it("resolves the standard and reduced rates", () => {
    expect(rule("sales_10", "2026-11-02")?.ratePercent).toBe(10);
    expect(rule("purchase_8r", "2026-11-02")?.ratePercent).toBe(8);
    expect(rule("purchase_10", "2026-11-02")?.deductiblePercent).toBe(100);
    expect(rule("na", "2026-11-02")?.ratePercent).toBe(0);
  });

  it("follows the transitional credit ratio for purchases without an invoice", () => {
    const ratio = (date: string) => rule("purchase_10_ni", date)?.deductiblePercent;
    expect(ratio("2026-09-30")).toBe(80);
    expect(ratio("2026-10-01")).toBe(70);
    expect(ratio("2028-09-30")).toBe(70);
    expect(ratio("2028-10-01")).toBe(50);
    expect(ratio("2030-09-30")).toBe(50);
    expect(ratio("2030-10-01")).toBe(30);
    expect(ratio("2031-09-30")).toBe(30);
    expect(ratio("2031-10-01")).toBe(0);
    expect(rule("purchase_8r_ni", "2027-06-01")).toMatchObject({
      ratePercent: 8,
      deductiblePercent: 70,
    });
  });

  it("has 1% for food and drink from 2027-04-01, beside 8%", () => {
    const food = [
      "sales_1r",
      "purchase_1r",
      "purchase_1r_ni",
      "purchase_1r_books_small",
      "purchase_1r_books_vending",
    ];
    for (const code of food) {
      expect(rule(code, "2027-03-31"), code).toBeUndefined();
      // No end: returns and the seller's rate reach past 2029-03-31.
      for (const date of ["2027-04-01", "2029-03-31", "2029-04-01", "2033-01-01"]) {
        expect(rule(code, date)?.ratePercent, code).toBe(1);
      }
    }
    for (const date of ["2027-03-31", "2027-04-01", "2029-04-01"]) {
      expect(rule("sales_8r", date)?.ratePercent).toBe(8);
      expect(rule("purchase_8r", date)?.ratePercent).toBe(8);
    }
    expect(TAX_CATEGORY_CODES.filter((code) => code.startsWith("purchase_1r_books_"))).toHaveLength(
      2,
    );
  });

  it("credits 1% without an invoice by the same schedule", () => {
    const ratio = (date: string) => rule("purchase_1r_ni", date)?.deductiblePercent;
    expect(ratio("2027-04-01")).toBe(70);
    expect(ratio("2028-09-30")).toBe(70);
    expect(ratio("2028-10-01")).toBe(50);
    expect(ratio("2030-09-30")).toBe(50);
    expect(ratio("2030-10-01")).toBe(30);
    expect(ratio("2031-10-01")).toBe(0);
  });

  it("returns undefined before any rule and rejects ambiguous data", () => {
    expect(rule("sales_10", "2019-09-30")).toBeUndefined();
    const duplicated: TaxRateRule[] = [
      {
        taxCategoryCode: "x",
        effectiveFrom: "2026-01-01",
        effectiveTo: null,
        ratePercent: 10,
        deductiblePercent: null,
        enabled: true,
      },
      {
        taxCategoryCode: "x",
        effectiveFrom: "2026-01-01",
        effectiveTo: null,
        ratePercent: 8,
        deductiblePercent: null,
        enabled: true,
      },
    ];
    expect(() => resolveTaxRule("x", "2026-06-01", duplicated)).toThrow(/TAX_RULE_AMBIGUOUS/);
  });
});

describe("book-only purchase exceptions", () => {
  const input = { date: "2029-09-30" as const, gross: 8_800n, taxable: true, smallEligible: true };
  const small = "purchase_10_books_small";
  const transit = "purchase_10_books_public_transport";

  it("enforces the gross limits and last day of the small purchase rule", () => {
    expect(bookOnlyPurchaseProblem(small, input)).toBeNull();
    expect(
      bookOnlyPurchaseProblem(small, { ...input, smallEligible: false, missingBefore: true }),
    ).toBe("少額特例の対象か判定できません。設定 › 会計期間 の導入前の期を入力してください");
    expect(bookOnlyPurchaseProblem(small, { ...input, gross: 10_000n })).toContain("10,000円未満");
    expect(bookOnlyPurchaseProblem(small, { ...input, date: "2029-10-01" })).not.toBeNull();
    expect(bookOnlyPurchaseProblem(small, { ...input, taxable: false })).not.toBeNull();
    expect(bookOnlyPurchaseProblem(transit, { ...input, gross: 29_999n })).toBeNull();
    expect(bookOnlyPurchaseProblem(transit, { ...input, gross: 30_000n })).not.toBeNull();
  });

  it("allows either sales threshold, including a corporation without a base period", () => {
    const basis = { yearId: "basis", startDate: "2027-04-01", endDate: "2028-03-31" } as const;
    const specific = {
      yearId: "specific",
      startDate: "2028-04-01",
      endDate: "2028-09-30",
    } as const;
    const assessment = (annual: bigint, half: bigint) =>
      assessConsumptionTax({ basis: [basis], specific }, false, (range) =>
        range.yearId === basis.yearId ? annual : half,
      );
    expect(allowsSmallPurchaseException(assessment(100_000_000n, 50_000_001n))).toBe(true);
    expect(allowsSmallPurchaseException(assessment(100_000_001n, 50_000_000n))).toBe(true);
    expect(allowsSmallPurchaseException(assessment(100_000_001n, 50_000_001n))).toBe(false);
    expect(
      allowsSmallPurchaseException(
        assessConsumptionTax({ basis: [], specific }, false, () => 50_000_001n),
      ),
    ).toBe(true);
  });
});
