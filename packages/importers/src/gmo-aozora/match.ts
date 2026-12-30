import type { CalendarDate, Money } from "@niho-finance/ledger";
import type { WalletTransactionDraft } from "../types";

const DIGITS = /^\d+$/;

/** `itemKey` order: numerically for keys of digits (µs timestamps), else as text. */
function compareItemKeys(a: string, b: string): number {
  if (DIGITS.test(a) && DIGITS.test(b)) {
    const left = BigInt(a);
    const right = BigInt(b);
    return left < right ? -1 : left > right ? 1 : 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function dayAmount(txnDate: CalendarDate, amount: Money): string {
  return `${txnDate}|${amount}`;
}

/** A line the wallet already has, with what tells apart lines of the same day and amount. */
export interface ExistingLine {
  txnDate: CalendarDate;
  amount: Money;
  balanceAfter?: Money | null | undefined;
  descriptionRaw?: string | undefined;
}

/** Wording compared without spaces and without full-width / half-width differences. */
function wording(text: string): string {
  return text.normalize("NFKC").replace(/\s/gu, "");
}

/**
 * Ties new lines to the wallet's lines from the other source (19-bank-api §3.3): for each (date,
 * amount), with `c` existing lines, `min(c, n)` of the `n` drafts are the same transactions
 * (`matched` with their line, not imported); the rest are new (`insert`, in the order of
 * `drafts`). A draft whose balance is also the same is tied first, then one with the same wording,
 * then the drafts in `externalId` order. `drafts` are the lines no stored ID or tie matched.
 */
export function matchExistingLines<T extends ExistingLine>(
  drafts: readonly WalletTransactionDraft[],
  existing: readonly T[],
): { insert: WalletTransactionDraft[]; matched: { draft: WalletTransactionDraft; line: T }[] } {
  const remaining = new Map<string, T[]>();
  for (const line of existing) {
    const key = dayAmount(line.txnDate, line.amount);
    remaining.set(key, [...(remaining.get(key) ?? []), line]);
  }
  const tied = new Map<WalletTransactionDraft, T>();
  const byId = [...drafts].sort((a, b) => compareItemKeys(a.externalId, b.externalId));
  const tie = (same: (draft: WalletTransactionDraft, line: T) => boolean) => {
    for (const draft of byId) {
      if (tied.has(draft)) continue;
      const lines = remaining.get(dayAmount(draft.txnDate, draft.amount)) ?? [];
      const at = lines.findIndex((line) => same(draft, line));
      if (at >= 0) tied.set(draft, lines.splice(at, 1)[0]!);
    }
  };
  tie(
    (draft, line) =>
      (draft.balanceAfter ?? null) !== null && draft.balanceAfter === line.balanceAfter,
  );
  tie(
    (draft, line) =>
      line.descriptionRaw !== undefined &&
      wording(draft.descriptionRaw) === wording(line.descriptionRaw),
  );
  tie(() => true);
  return {
    insert: drafts.filter((draft) => !tied.has(draft)),
    matched: byId.flatMap((draft) => {
      const line = tied.get(draft);
      return line ? [{ draft, line }] : [];
    }),
  };
}
