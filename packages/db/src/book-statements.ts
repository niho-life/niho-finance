import type { Feature } from "./features/types";
import { features } from "./features";
import { SettingsError } from "./errors";
import type { Db } from "./audit";
import type { WithdrawalPayment } from "./outgoing-allocations";

export function bookStatements() {
  return features.find((feature) => feature.statements)?.statements;
}

export function requireStatements() {
  const statements = bookStatements();
  if (!statements) throw new SettingsError("明細を扱うには帳簿を入にしてください");
  return statements;
}

export async function withdrawalPayments(db: Db, ids: string[]) {
  return bookStatements()?.withdrawalPayments(db, ids) ?? new Map<string, WithdrawalPayment[]>();
}
export async function cancelStatementDeposit(
  ...args: Parameters<NonNullable<Feature["statements"]>["cancelDepositAllocation"]>
) {
  const statements = bookStatements();
  if (statements) return statements.cancelDepositAllocation(...args);
  const [tx, journalEntryId] = args;
  if (await tx.depositAllocation.count({ where: { journalEntryId, cancelledAt: null } }))
    throw new SettingsError("明細と照合した入金です。帳簿を入にして取り消してください");
  return false;
}
