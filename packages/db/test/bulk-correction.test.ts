import { expect, it } from "vitest";
import { STANDARD_TAX_RATE_RULES } from "@niho-finance/ledger";
import { inclusiveCorrectionTax } from "../src/entries";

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
