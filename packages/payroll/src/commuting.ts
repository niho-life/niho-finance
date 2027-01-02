import type { CalendarDate, Money } from "@niho-finance/ledger";
import { findCommutingTable } from "./registry";

export const COMMUTE_METHODS = ["unset", "transit", "vehicle", "both"] as const;
export interface Commuting {
  commuteMethod: (typeof COMMUTE_METHODS)[number];
  commuteFare: Money;
  commuteKm: number;
  commuteParking: Money;
  commuteToll: Money;
}

export function splitCommute(amount: Money, paymentDate: CalendarDate, terms: Commuting) {
  const table = findCommutingTable(paymentDate);
  const { commuteMethod, commuteFare, commuteKm, commuteParking, commuteToll } = terms;
  if (!table || commuteMethod === "unset") {
    return {
      limit: null,
      taxable: 0n,
      nonTaxable: amount,
      warning: commuteMethod === "unset" && amount > 150000n,
    };
  }
  let limit = commuteMethod === "vehicle" ? 0n : commuteFare;
  if (commuteMethod !== "transit") {
    limit += commuteToll;
    const band = table.bands.filter(({ km }) => commuteKm >= km).at(-1);
    if (band)
      limit +=
        band.amount + (commuteParking < table.parkingLimit ? commuteParking : table.parkingLimit);
  }
  if (limit > table.monthlyLimit) limit = table.monthlyLimit;
  const nonTaxable = amount < limit ? amount : limit;
  return { limit, taxable: amount - nonTaxable, nonTaxable, warning: false };
}
