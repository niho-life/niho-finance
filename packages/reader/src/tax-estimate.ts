import type { TaxCategoryCode } from "@niho-finance/ledger";
import type { Reading, ReadingRatePercent } from "./reading";

/** The issuer's registration on the transaction date; `unknown` when not looked up (20-reader §6). */
export type RegistrationStatusAtDate = "registered" | "not_registered" | "unknown";

/** 課税仕入 of each rate, from an issuer registered and not registered on the date. */
const PURCHASE_ESTIMATES = {
  10: { registered: "purchase_10", not_registered: "purchase_10_ni" },
  8: { registered: "purchase_8r", not_registered: "purchase_8r_ni" },
  1: { registered: "purchase_1r", not_registered: "purchase_1r_ni" },
} as const satisfies Record<
  Exclude<ReadingRatePercent, 0>,
  Record<Exclude<RegistrationStatusAtDate, "unknown">, TaxCategoryCode>
>;

type PurchaseEstimate = (typeof PURCHASE_ESTIMATES)[keyof typeof PURCHASE_ESTIMATES];
export type EstimatedPurchaseTaxCategory =
  PurchaseEstimate[keyof PurchaseEstimate] | Extract<TaxCategoryCode, "purchase_out">;

/**
 * Whether the issuer is outside Japan: as read, else a total in a foreign currency (readings made
 * before the item existed, and documents that print no address).
 */
export function isOverseasIssuer(reading: Pick<Reading, "issuerOverseas" | "currency">): boolean {
  return reading.issuerOverseas ?? reading.currency !== "JPY";
}

/**
 * The purchase tax category a rate line suggests (20-reader §6). An unregistered issuer gives the
 * transitional `_ni` category, whose deductible ratio `TaxRateRule` fixes by date — except one
 * outside Japan, whose services the transitional measure does not cover (03 §2.7). Nothing is
 * estimated without a lookup or for 0%; the bookkeeping-only exceptions (03 §2.4) are not guessed.
 */
export function estimatePurchaseTaxCategory(
  ratePercent: ReadingRatePercent,
  status: RegistrationStatusAtDate,
  overseas = false,
): EstimatedPurchaseTaxCategory | null {
  if (status === "unknown" || ratePercent === 0) return null;
  if (status === "not_registered" && overseas) return "purchase_out";
  return PURCHASE_ESTIMATES[ratePercent][status];
}
