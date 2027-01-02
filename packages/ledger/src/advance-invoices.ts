import type { CalendarDate } from "./date";
import type { Money } from "./money";

export interface AdvanceMovement {
  kind?: "advance" | "refund";
  amount: Money;
  fee: Money;
  cancelled: boolean;
}

/** 18 §20.2. Applications live on the receiving invoice, refunds on the advance. */
export function advanceBalance(movements: Iterable<AdvanceMovement>) {
  let received = 0n;
  let used = 0n;
  for (const item of movements) {
    if (item.cancelled) continue;
    if (item.kind) used += item.amount;
    else received += item.amount + item.fee;
  }
  return { received, used, remaining: received - used };
}

export function advanceLimit(remaining: Money, balance: Money) {
  return remaining < balance ? remaining : balance;
}

export function advanceStart(posting: CalendarDate, lastPaid: CalendarDate) {
  return posting > lastPaid ? posting : lastPaid;
}

export function invoiceDueNow(total: Money, advances: readonly { amount: Money }[]) {
  return total - advances.reduce((sum, item) => sum + item.amount, 0n);
}

export function invoiceReceiptAmount(total: Money, movements: readonly AdvanceMovement[]) {
  return invoiceDueNow(
    total,
    movements.filter((item) => item.kind === "advance" && !item.cancelled),
  );
}
