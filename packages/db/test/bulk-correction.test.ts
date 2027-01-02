import { expect, it } from "vitest";
import { STANDARD_TAX_RATE_RULES } from "@niho-finance/ledger";
import { bulkTaxFitsAccount, inclusiveCorrectionTax } from "../src/entries";

it("税込の変更行は伝票と同じ端数処理で税額を再計算する", () => {
  const rules = [...STANDARD_TAX_RATE_RULES];
  expect(inclusiveCorrectionTax(2000n, "purchase_10", "2026-11-01", rules)).toEqual({
    amount: 2000n,
    taxAmount: 181n,
  });
  expect(inclusiveCorrectionTax(2000n, "purchase_8r", "2026-11-01", rules)).toEqual({
    amount: 2000n,
    taxAmount: 148n,
  });
  expect(inclusiveCorrectionTax(2000n, "na", "2026-11-01", rules)).toEqual({
    amount: 2000n,
    taxAmount: 0n,
  });
  expect(() => inclusiveCorrectionTax(2000n, "purchase_10", "2026-11-01", [])).toThrow("税率");
});

it("税区分の一括訂正は貸借を問わず科目と既定の税区分で対象を選ぶ", () => {
  const wallets = new Set(["wallet"]);
  const expense = {
    id: "cost",
    code: "5330",
    kind: "expense",
    defaultTaxCategoryCode: "na",
  } as const;
  const revenue = { ...expense, code: "4010", kind: "revenue" } as const;
  const asset = {
    ...expense,
    code: "1510",
    kind: "asset",
    defaultTaxCategoryCode: "purchase_10",
  } as const;
  expect(bulkTaxFitsAccount(expense, "purchase", wallets)).toBe(true);
  expect(bulkTaxFitsAccount(expense, "sales", wallets)).toBe(false);
  expect(bulkTaxFitsAccount(revenue, "sales", wallets)).toBe(true);
  expect(bulkTaxFitsAccount(revenue, "purchase", wallets)).toBe(false);
  expect(bulkTaxFitsAccount(asset, "purchase", wallets)).toBe(true);
  expect(bulkTaxFitsAccount(asset, "sales", wallets)).toBe(false);
  for (const account of [
    { ...asset, code: "1200", defaultTaxCategoryCode: "na" },
    { ...asset, code: "1100", isCashLike: true },
    { ...asset, id: "wallet" },
    { ...asset, code: "2110", kind: "liability" },
    { ...asset, code: "1400" },
    { ...asset, code: "2310" },
  ] as const) {
    expect(bulkTaxFitsAccount(account, "purchase", wallets)).toBe(false);
    expect(bulkTaxFitsAccount(account, "sales", wallets)).toBe(false);
  }
});
