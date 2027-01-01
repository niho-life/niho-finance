import type { CalendarDate } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { toDbDate } from "./dates";
import type { Prisma } from "./prisma";

/** Shared scope for actionable pending imports and closing checklist step 1. */
export const PENDING_STATEMENT_WORK_WHERE = {
  cancelledAt: null,
  status: "pending",
  autoPosted: false,
} satisfies Prisma.WalletTransactionWhereInput;

/** Pending lines of every wallet, optionally through the closing date. */
export function countPendingWalletTransactions(db: Db, through?: CalendarDate): Promise<number> {
  return db.walletTransaction.count({
    where: {
      ...PENDING_STATEMENT_WORK_WHERE,
      ...(through ? { txnDate: { lte: toDbDate(through) } } : {}),
    },
  });
}
