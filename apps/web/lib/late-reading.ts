import { formatYenInput } from "@niho-finance/ledger";

/*
 * A reading that finishes after the expense form is open (20-reader §10.5): it fills what the person
 * has not changed, and nothing else.
 */

export type ReadingField = "entryDate" | "amount" | "partnerId" | "description";

export interface LateReading {
  txnDate: string | null;
  amount: string | null;
  partnerId: string | null;
  description: string | null;
}

export function lateReadingPatch(
  reading: LateReading,
  options: {
    /** Changed by the person (or given to the form): whether empty or not, they stay. */
    keep: ReadonlySet<ReadingField>;
    partnerIds: ReadonlySet<string>;
    descriptionMax: number;
  },
): Partial<Record<ReadingField, string>> {
  const patch: Partial<Record<ReadingField, string>> = {};
  if (reading.txnDate) patch.entryDate = reading.txnDate;
  const amount = reading.amount === null ? null : BigInt(reading.amount);
  if (amount !== null && amount > 0n) patch.amount = formatYenInput(amount);
  if (reading.partnerId && options.partnerIds.has(reading.partnerId)) {
    patch.partnerId = reading.partnerId;
  }
  if (reading.description) {
    patch.description = reading.description.slice(0, options.descriptionMax);
  }
  for (const field of options.keep) delete patch[field];
  return patch;
}

/** Whether the chosen 科目 is there because of the reading's category (「読み取りの候補」). */
export function accountFromReading(input: {
  byHand: boolean;
  accountId: string;
  suggestion: string | undefined;
  /** The partner's last and default 科目, which come first. */
  preferred: readonly (string | null | undefined)[];
}): boolean {
  return (
    !input.byHand &&
    Boolean(input.suggestion) &&
    input.accountId === input.suggestion &&
    !input.preferred.includes(input.accountId)
  );
}
