import {
  cancelDepositAllocation,
  cancelOutgoingAllocations,
  lockOutgoingAllocations,
  withdrawalPayments,
} from "../statement-deposits";
import { settleWalletTransactionWithEntry, reopenWalletTransaction } from "../statement-settlement";

export const statementOperations = {
  cancelDepositAllocation,
  cancelOutgoingAllocations,
  lockOutgoingAllocations,
  withdrawalPayments,
  settleWalletTransactionWithEntry,
  reopenWalletTransaction,
};
