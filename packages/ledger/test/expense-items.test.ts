import { describe, expect, it } from "vitest";
import {
  BOOK_ONLY_PURCHASES,
  distanceAmount,
  expenseNeedsRegistration,
  expenseTaxCategoryCode,
  expenseTaxRate,
  parseTenths,
  resolveTaxRule,
  STANDARD_TAX_RATE_RULES,
  tenthsText,
} from "../src";

describe("expense purchases", () => {
  const spentOn = "2026-12-31";
  for (const base of ["purchase_10", "purchase_8r", "purchase_10_ni", "purchase_8r_ni"]) {
    for (const taxRate of ["10", "8", "none"] as const) {
      for (const registration of ["registered", "none", "unknown"] as const) {
        it([base, taxRate, registration].join(" "), () => {
          const normal = taxRate === "10" ? "purchase_10" : "purchase_8r";
          const without =
            registration === "none" || (registration === "unknown" && base.endsWith("_ni"));
          expect(expenseTaxCategoryCode(base, { spentOn, taxRate, registration })).toBe(
            taxRate === "none" ? null : without ? normal + "_ni" : normal,
          );
        });
      }
    }
  }
  it("preserves old and non-taxable categories", () => {
    for (const base of ["na", "purchase_out", "purchase_exempt"]) {
      expect(expenseTaxCategoryCode(base, { spentOn })).toBe(base);
      expect(expenseTaxCategoryCode(base, { spentOn, taxRate: "none", registration: "none" })).toBe(
        base,
      );
      expect(expenseTaxCategoryCode(base, { spentOn, taxRate: "10" })).toBeNull();
    }
    expect(expenseTaxCategoryCode("purchase_8r_ni", { spentOn })).toBe("purchase_8r_ni");
    expect(expenseTaxCategoryCode("purchase_10", { spentOn, taxRate: "8" }, [])).toBeNull();
  });
  it.each([
    ["2023-09-30", 100],
    ["2023-10-01", 80],
    ["2026-09-30", 80],
    ["2026-10-01", 70],
    ["2028-09-30", 70],
    ["2028-10-01", 50],
    ["2030-09-30", 50],
    ["2030-10-01", 30],
    ["2031-09-30", 30],
    ["2031-10-01", 0],
  ] as const)("uses the rate on %s", (date, credit) => {
    for (const taxRate of ["10", "8"] as const) {
      const code = expenseTaxCategoryCode("purchase_10", {
        spentOn: date,
        taxRate,
        registration: "none",
      });
      expect(resolveTaxRule(code!, date, STANDARD_TAX_RATE_RULES)?.deductiblePercent).toBe(credit);
    }
  });
  it("uses every rate of a book-only reason", () => {
    for (const row of BOOK_ONLY_PURCHASES) {
      expect(
        expenseTaxCategoryCode("purchase_10", {
          spentOn: row.ratePercent === 1 ? "2027-04-01" : spentOn,
          taxRate: row.ratePercent === 10 ? "10" : row.ratePercent === 8 ? "8" : "1",
          registration: "none",
          bookOnlyReason: row.reason.key,
        }),
      ).toBe(row.code);
    }
  });
  it("takes 1% from 2027-04-01, with the registration and the reasons food can have", () => {
    const tax = (date: string, input: Partial<Parameters<typeof expenseTaxCategoryCode>[1]>) =>
      expenseTaxCategoryCode("purchase_10", { spentOn: date, taxRate: "1", ...input });
    expect(tax("2027-03-31", { registration: "registered" })).toBeNull();
    expect(tax("2027-04-01", { registration: "registered" })).toBe("purchase_1r");
    expect(tax("2027-04-01", { registration: "none" })).toBe("purchase_1r_ni");
    expect(tax("2027-04-01", { registration: "none", bookOnlyReason: "vending" })).toBe(
      "purchase_1r_books_vending",
    );
    expect(
      tax("2027-04-01", { registration: "none", bookOnlyReason: "public_transport" }),
    ).toBeNull();
    for (const code of ["purchase_1r", "purchase_1r_ni", "purchase_1r_books_small"]) {
      expect(expenseTaxRate(code)).toBe("1");
    }
  });
  it("asks for a registration number only where it decides the tax", () => {
    const needs = (exception: string | null, amount: bigint, taxRate: "10" | "none" = "10") =>
      expenseNeedsRegistration({ taxRate, exception, amount });
    expect(needs(null, 100n)).toBe(true);
    expect(needs(null, 100n, "none")).toBe(false);
    expect(needs("public_transport", 29_999n)).toBe(false);
    expect(needs("public_transport", 30_000n)).toBe(true);
    expect(needs("business_travel", 1_000_000n)).toBe(false);
  });
  it("rounds once after doubling the one-way distance", () => {
    const input = { distanceTenths: parseTenths("1.1"), unitPriceTenths: 155 };
    expect(distanceAmount({ ...input, direction: "one_way" })).toBe(17n);
    expect(distanceAmount({ ...input, direction: "round_trip" })).toBe(34n);
    expect(
      distanceAmount({ distanceTenths: "15", unitPriceTenths: 105, direction: "round_trip" }),
    ).toBe(31n);
    expect(tenthsText(input.distanceTenths)).toBe("1.1");
    expect(parseTenths("1.01")).toBe("");
  });
});
