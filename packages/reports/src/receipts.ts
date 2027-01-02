import {
  addDays,
  addMonthsClamped,
  daysBetween,
  INPUT_TAX_ACCOUNT_CODE,
  normalSide,
  OUTPUT_TAX_ACCOUNT_CODE,
  PAYMENT_FEE_ACCOUNT_CODE,
  RECEIVABLE_ACCOUNT_CODE,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import { firstDayOfMonth, yearEarlier, type ReportPeriod } from "./period";
import {
  indexSource,
  requireAccount,
  type ReportSource,
  type ReportLine,
  type ReportWallet,
} from "./source";

type Range = Pick<ReportPeriod, "from" | "to">;
export type ReceiptPending = { walletId: string; pendingCount: number };

function amounts() {
  return {
    opening: 0n,
    sales: 0n,
    refunds: 0n,
    transfer: 0n,
    fees: 0n,
    deposits: 0n,
    other: 0n,
    closing: 0n,
  };
}

export interface ReceiptRow extends ReturnType<typeof amounts> {
  label: string;
  accountId: string | null;
  wallet: ReportWallet | null;
  pendingCount: number;
  unconfirmed: boolean;
}

function row(
  label: string,
  accountId: string | null = null,
  wallet: ReportWallet | null = null,
): ReceiptRow {
  return { ...amounts(), label, accountId, wallet, pendingCount: 0, unconfirmed: false };
}

function key(line: Pick<ReportLine, "accountId" | "subAccountId">) {
  return [line.accountId, line.subAccountId].join("\0");
}

function paymentWallets(source: ReportSource) {
  return source.wallets.filter((w) => w.isActive && (w.kind === "stripe" || w.kind === "other"));
}

export function hasReceipts(source: ReportSource, year: ReportPeriod["fiscalYear"]) {
  const keys = new Set(paymentWallets(source).map(key));
  if (!keys.size) return false;
  const balances = new Map<string, Money>();
  for (const entry of source.entries) {
    if (entry.entryDate > year.endDate) continue;
    for (const line of entry.lines) {
      const id = key(line);
      if (!keys.has(id)) continue;
      if (entry.entryDate >= year.startDate) return true;
      balances.set(id, (balances.get(id) ?? 0n) + signed(line));
    }
  }
  return [...balances.values()].some((value) => value !== 0n);
}

function signed(line: ReportLine) {
  return line.side === "debit" ? line.amount : -line.amount;
}

export function receiptPeriods(source: ReportSource, period: ReportPeriod, today: CalendarDate) {
  const { from, preset } = period;
  const to =
    (preset === "month" || preset === "year") && from <= today && today < period.to
      ? today
      : period.to;
  const current = { ...period, to, segmentId: null };
  let previous: Range;
  if (preset === "month") {
    previous = { from: firstDayOfMonth(addMonthsClamped(from, -1)), to: addMonthsClamped(to, -1) };
  } else if (preset === "year") {
    previous = { from: yearEarlier(from), to: yearEarlier(to) };
  } else {
    previous = { from: addDays(from, -daysBetween(from, to) - 1), to: addDays(from, -1) };
  }
  // A comparison may span consecutive years. A gap in the book makes it unavailable.
  let next = previous.from;
  for (const year of source.fiscalYears) {
    if (year.startDate <= next && next <= year.endDate) next = addDays(year.endDate, 1);
  }
  return { current, previous: next > previous.to ? previous : null };
}

// Only offset amounts that can be assigned without choosing between competing wallets.
function transferInvoice(movements: Map<ReceiptRow, Money>, invoice: ReceiptRow) {
  const balance = movements.get(invoice) ?? 0n;
  if (!balance) return;
  const opposing = [...movements].filter(([, value]) => value * balance < 0n);
  const sum = opposing.reduce((total, [, value]) => total + value, 0n);
  if (opposing.length > 1 && (balance + sum) * balance < 0n) return;
  let remaining = balance;
  for (const [target, value] of opposing) {
    const transfer = (remaining + value) * remaining < 0n ? -remaining : value;
    target.transfer += transfer;
    invoice.transfer -= transfer;
    movements.set(target, value - transfer);
    remaining += transfer;
  }
  movements.set(invoice, remaining);
}

export function buildReceiptsReport(
  source: ReportSource,
  period: Range,
  pending: readonly ReceiptPending[] = [],
) {
  const index = indexSource(source);
  const invoice = row(
    "請求書",
    source.accounts.find((a) => a.code === RECEIVABLE_ACCOUNT_CODE)?.id,
  );
  const wallets = new Map(paymentWallets(source).map((w) => [key(w), row(w.name, w.accountId, w)]));
  const cash = row("銀行・現金");
  const other = row("その他");
  const rows = [invoice, ...wallets.values(), cash, other];
  const bank = new Set(
    source.wallets.filter((w) => w.kind === "bank" || w.kind === "cash").map(key),
  );
  const closing = new Set(source.entries.filter((e) => e.kind === "closing").map((e) => e.id));
  const active = new Set<ReceiptRow>();
  let salesTax = 0n;
  let netSales = 0n;
  let confirmedFees = 0n;
  for (const entry of index.entries) {
    if (entry.entryDate > period.to) break;
    if (closing.has(entry.id) || (entry.reversalOfId && closing.has(entry.reversalOfId))) continue;
    const opening = entry.entryDate < period.from || index.carriedOpeningIds.has(entry.id);
    const movements = new Map<ReceiptRow, Money>();
    const values = amounts();
    let outputTax = 0n;
    let inputTax = 0n;
    let hasFees = false;
    for (const line of entry.lines) {
      const amount = signed(line);
      const account = requireAccount(index, line.accountId);
      const target =
        wallets.get(key(line)) ?? (line.accountId === invoice.accountId ? invoice : null);
      if (target) {
        const change = normalSide(account.kind) === "debit" ? amount : -amount;
        if (opening) target.opening += change;
        else {
          active.add(target);
          movements.set(target, (movements.get(target) ?? 0n) + change);
        }
      } else if (opening) continue;
      else if (account.group === "sales") {
        netSales -= amount;
        if (amount < 0n) values.sales -= amount;
        else values.refunds += amount;
      } else if (account.code === OUTPUT_TAX_ACCOUNT_CODE) outputTax -= amount;
      else if (account.code === INPUT_TAX_ACCOUNT_CODE) inputTax += amount;
      else if (account.code === PAYMENT_FEE_ACCOUNT_CODE) {
        values.fees += amount;
        hasFees = true;
      } else if (bank.has(key(line))) values.deposits += amount;
    }
    const hasSales = values.sales !== 0n || values.refunds !== 0n;
    if (hasSales) {
      salesTax += outputTax;
      if (outputTax > 0n) values.sales += outputTax;
      else values.refunds -= outputTax;
    }
    if (hasFees) values.fees += inputTax;
    if (movements.size > 1) transferInvoice(movements, invoice);
    const remaining = [...movements].filter(([, amount]) => amount !== 0n);
    const single =
      movements.size === 1
        ? movements.keys().next().value
        : remaining.length === 1
          ? remaining[0]?.[0]
          : undefined;
    const direct = movements.size === 0 && values.deposits !== 0n;
    const target =
      single ?? (hasSales || (hasFees && movements.size > 0) ? (direct ? cash : other) : null);
    if (target) {
      active.add(target);
      target.sales += values.sales;
      target.refunds += values.refunds;
      target.fees += values.fees;
      target.deposits += values.deposits;
      // A direct sale is already settled. The unmatched counterpart goes in その他.
      target.other +=
        (movements.get(target) ?? 0n) -
        values.sales +
        values.refunds +
        values.fees +
        values.deposits;
    }
    for (const [receiver, amount] of movements) {
      if (receiver !== target) receiver.other += amount;
    }
  }
  const counts = new Map(pending.map((p) => [p.walletId, p.pendingCount]));
  const total = row("合計");
  const visible = rows.filter((r) => active.has(r) || r.opening !== 0n);
  for (const r of visible) {
    r.closing = r.opening + r.sales - r.refunds + r.transfer - r.fees - r.deposits + r.other;
    if (r.wallet) {
      r.pendingCount = counts.get(r.wallet.id) ?? 0;
      r.unconfirmed = r.pendingCount > 0 || (r.fees === 0n && (r.sales > 0n || r.transfer !== 0n));
    }
    if (!r.unconfirmed) confirmedFees += r.fees;
    total.unconfirmed ||= r.unconfirmed;
    for (const column of Object.keys(amounts()) as (keyof ReturnType<typeof amounts>)[]) {
      total[column] += r[column];
    }
  }
  return {
    rows: visible,
    total,
    confirmedFees,
    hasTransfer: visible.some((r) => r.transfer !== 0n),
    netSales,
    salesTax,
  };
}

export type ReceiptsReport = ReturnType<typeof buildReceiptsReport>;
