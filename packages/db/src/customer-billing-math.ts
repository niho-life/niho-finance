// Requires features: deal-profit
import { allocate, sum, type Share } from "./deal-profit-math";
import type { BillingRow } from "./features/types";

export function billingShares(
  total: bigint,
  balance: bigint,
  shares: Share[],
  owners: ReadonlyMap<string, string>,
  recipient: string | null,
) {
  const unpaid = allocate(balance, shares);
  return allocate(total, shares).map(({ dealId, amount }, index) => ({
    dealId,
    customerId: (dealId && owners.get(dealId)) || recipient,
    total: amount,
    balance: unpaid[index]!.amount,
  }));
}

export function billingTotals(
  rows: { total: bigint; balance: bigint; queue: string | null; status: string }[],
) {
  const issued = rows.filter((row) => row.status !== "draft" && row.status !== "void");
  const billed = sum(issued.map((row) => row.total));
  const unpaid = sum(issued.map((row) => row.balance));
  const overdue = sum(issued.filter((row) => row.queue === "overdue").map((row) => row.balance));
  return { billed, paid: billed - unpaid, unpaid, overdue };
}

export function unbilled(input: {
  completed: boolean;
  won: boolean;
  amount: bigint | null;
  orders: { amount: bigint; taxAmount: bigint; grossBalance: bigint | null }[];
  netSales: bigint;
  exempt: boolean;
  standardRate: number;
}) {
  const { completed, won, amount, orders, netSales, exempt, standardRate } = input;
  if (completed) return 0n;
  if (!orders.length && (!won || amount === null)) return null;
  const plain = orders.filter((o) => o.grossBalance === null);
  const gross = sum(orders.map((o) => o.grossBalance ?? 0n));
  if (orders.length && !plain.length) return gross;
  const net = orders.length ? sum(plain.map((o) => o.amount)) : amount!;
  const remaining = net - netSales;
  if (remaining <= 0n) return gross;
  if (exempt) return gross + remaining;
  const tax = orders.length
    ? net
      ? (remaining * sum(plain.map((o) => o.taxAmount))) / net
      : 0n
    : (remaining * BigInt(standardRate)) / 100n;
  return gross + remaining + tax;
}

function rank({ queue }: BillingRow) {
  if (queue === "overdue") return 0;
  if (queue === "receivable") return 1;
  return queue === "paid" ? 3 : 2;
}
/** 期日超過、入金待ち、下書き、入金済みの新しい 3 件の順。 */
export function listedRows<T extends BillingRow>(all: T[]) {
  const sorted = [...all].sort((a, b) => {
    const order = rank(a) - rank(b);
    if (order) return order;
    if (rank(a) < 2)
      return (
        (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") ||
        b.issueDate.localeCompare(a.issueDate)
      );
    return (
      (b.paidOn ?? b.issueDate).localeCompare(a.paidOn ?? a.issueDate) || b.id.localeCompare(a.id)
    );
  });
  const paid = sorted.findIndex((row) => row.queue === "paid");
  const rows = paid < 0 ? sorted : sorted.slice(0, paid + 3);
  const remaining = sorted.slice(rows.length);
  return { rows, remaining, more: remaining.length > 0 };
}
