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
  return (await bookStatements()?.cancelDepositAllocation(...args)) ?? false;
}
