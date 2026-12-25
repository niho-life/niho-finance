import type { TaxCategoryCode } from "@niho-finance/ledger";
import type { Reading, ReadingRatePercent } from "./reading";

/** The issuer's registration on the transaction date; `unknown` when not looked up (20-reader §6). */
export type RegistrationStatusAtDate = "registered" | "not_registered" | "unknown";

export type EstimatedPurchaseTaxCategory = Extract<
  TaxCategoryCode,
  "purchase_10" | "purchase_8r" | "purchase_10_ni" | "purchase_8r_ni" | "purchase_out"
>;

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
  if (status === "registered") return ratePercent === 10 ? "purchase_10" : "purchase_8r";
  if (overseas) return "purchase_out";
  return ratePercent === 10 ? "purchase_10_ni" : "purchase_8r_ni";
}
