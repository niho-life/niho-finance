import { bookOnlyPurchase } from "@niho-finance/ledger";

export type TaxRateKey = "standard" | "reduced";
export const TAX_RATE_KEYS: readonly TaxRateKey[] = ["standard", "reduced"];
export type RateAmounts = Record<TaxRateKey, bigint>;

export const zeroRates = (): RateAmounts => ({ standard: 0n, reduced: 0n });
export const totalOf = (values: RateAmounts) => values.standard + values.reduced;
export const roundDown = (amount: bigint, unit: bigint) => (amount / unit) * unit;
export const atLeastZero = (amount: bigint) => (amount > 0n ? amount : 0n);
export const nationalTax = (base: bigint, rate: TaxRateKey) =>
  rate === "standard" ? (base * 78n) / 1_000n : (base * 624n) / 10_000n;
export const nationalPart = (gross: bigint, rate: TaxRateKey) =>
  rate === "standard" ? (gross * 78n) / 1_100n : (gross * 624n) / 10_800n;

/**
 * 10% / 8% by the category code. `null` for a category without a tax and for 1%（飲食料品）, which
 * the estimates and the filing do not compute yet: they show no figures for a year that has it.
 */
export function taxRateKeyOf(code: string): TaxRateKey | null {
  if (code === "sales_10" || code === "purchase_10" || code === "purchase_10_ni") return "standard";
  if (code === "sales_8r" || code === "purchase_8r" || code === "purchase_8r_ni") return "reduced";
  const purchase = bookOnlyPurchase(code);
  if (purchase?.ratePercent === 10) return "standard";
  return purchase?.ratePercent === 8 ? "reduced" : null;
}
