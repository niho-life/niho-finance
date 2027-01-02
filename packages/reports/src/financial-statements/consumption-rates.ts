import { isFoodTaxCategory, isReducedTaxCategory, getTaxCategory } from "@niho-finance/ledger";

/** 10%, 8%（軽減） and 1%（飲食料品, 2027-04-01〜2029-03-31）. */
export type TaxRateKey = "standard" | "reduced" | "food";
export const TAX_RATE_KEYS: readonly TaxRateKey[] = ["standard", "reduced", "food"];
export type RateAmounts = Record<TaxRateKey, bigint>;

/** `national`: 国税 7.8% / 6.24% / 0.78% of the net amount, in 1/10,000. */
const RATES: Readonly<Record<TaxRateKey, { percent: number; national: bigint }>> = {
  standard: { percent: 10, national: 780n },
  reduced: { percent: 8, national: 624n },
  food: { percent: 1, national: 78n },
};

export const ratePercentOf = (rate: TaxRateKey) => RATES[rate].percent;
export const ratesOf = (amount: (rate: TaxRateKey) => bigint): RateAmounts => ({
  standard: amount("standard"),
  reduced: amount("reduced"),
  food: amount("food"),
});
export const zeroRates = () => ratesOf(() => 0n);
export const totalOf = (values: RateAmounts) =>
  TAX_RATE_KEYS.reduce((sum, rate) => sum + values[rate], 0n);
export const roundDown = (amount: bigint, unit: bigint) => (amount / unit) * unit;
export const atLeastZero = (amount: bigint) => (amount > 0n ? amount : 0n);
/** 税込 × 100/110, 100/108 or 100/101. */
export const netOfTax = (gross: bigint, rate: TaxRateKey) =>
  (gross * 100n) / BigInt(100 + RATES[rate].percent);
export const nationalTax = (base: bigint, rate: TaxRateKey) =>
  (base * RATES[rate].national) / 10_000n;
/** The 国税 in a tax-inclusive amount, × `percent` of it, rounded down once. */
export const nationalPart = (gross: bigint, rate: TaxRateKey, percent = 100) =>
  (gross * RATES[rate].national * BigInt(percent)) / (BigInt(100 + RATES[rate].percent) * 10_000n);

/** The rate of a taxable category by its code; `null` for a category without a tax. */
export function taxRateKeyOf(code: string): TaxRateKey | null {
  if (isFoodTaxCategory(code)) return "food";
  if (isReducedTaxCategory(code)) return "reduced";
  return getTaxCategory(code)?.kind === "taxable" ? "standard" : null;
}
