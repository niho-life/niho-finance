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

/**
 * Ties new lines to the wallet's lines from the other source (19-bank-api §3.3): for each (date,
 * amount), with `c` existing lines, `min(c, n)` of the `n` drafts are the same transactions
 * (`matched`, not imported); the rest are new (`insert`, in the order of `drafts`). A draft whose
 * balance is also the same is tied first, then the drafts in `externalId` order. `drafts` are the
 * lines no stored ID matched; counted afresh every time, the answer is the same without storing
 * the ties.
 */
export function matchExistingLines(
  drafts: readonly WalletTransactionDraft[],
  existing: readonly {
    txnDate: CalendarDate;
    amount: Money;
    balanceAfter?: Money | null | undefined;
  }[],
): { insert: WalletTransactionDraft[]; matched: WalletTransactionDraft[] } {
  const remaining = new Map<string, (Money | null)[]>();
  for (const line of existing) {
    const key = dayAmount(line.txnDate, line.amount);
    remaining.set(key, [...(remaining.get(key) ?? []), line.balanceAfter ?? null]);
  }
  const tied = new Set<WalletTransactionDraft>();
  const byId = [...drafts].sort((a, b) => compareItemKeys(a.externalId, b.externalId));
  const tie = (sameBalance: boolean) => {
    for (const draft of byId) {
      const balances = remaining.get(dayAmount(draft.txnDate, draft.amount));
      if (tied.has(draft) || !balances?.length) continue;
      const balance = draft.balanceAfter ?? null;
      const at = sameBalance ? (balance === null ? -1 : balances.indexOf(balance)) : 0;
      if (at < 0) continue;
      balances.splice(at, 1);
      tied.add(draft);
    }
  };
  tie(true);
  tie(false);
  return {
    insert: drafts.filter((draft) => !tied.has(draft)),
    matched: byId.filter((draft) => tied.has(draft)),
  };
}
