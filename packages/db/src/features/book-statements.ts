import {
  cancelDepositAllocation,
  cancelOutgoingAllocations,
  lockOutgoingAllocations,
  withdrawalPayments,
} from "../statement-deposits";
import { settleWalletTransactionWithEntry, reopenWalletTransaction } from "../statement-settlement";

import { settleAfterImport } from "../statements";
import { syncStripeWallet } from "../stripe-links";

const syncForInvoice: typeof syncStripeWallet = (db, input, options) =>
  syncStripeWallet(db, input, { afterImport: settleAfterImport, ...options });

export const statementOperations = {
  syncStripeWallet: syncForInvoice,
  cancelDepositAllocation,
  cancelOutgoingAllocations,
  lockOutgoingAllocations,
  withdrawalPayments,
  settleWalletTransactionWithEntry,
  reopenWalletTransaction,
};
