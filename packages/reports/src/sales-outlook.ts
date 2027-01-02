import {
  defaultDueDate,
  monthPeriodEnd,
  resolveTaxRule,
  type CalendarDate,
  type PaymentTerms,
  type TaxRateRule,
} from "@niho-finance/ledger";
import { type CashPlanMovement, shiftPlanMonth } from "./cash-plan";
import { allocateYen } from "./segments";
import type { ReportFiscalYear } from "./source";

type Item = NonNullable<CashPlanMovement["item"]>;
type Layer = NonNullable<CashPlanMovement["layer"]>;
type Sale = {
  item: Item;
  partnerId: string | null;
  terms: PaymentTerms | null;
  due: CalendarDate | null;
  expectedOn: CalendarDate | null;
};
export type OutlookOrder = {
  id: string;
  due: CalendarDate | null;
  amount: bigint;
  tax: bigint;
  unbilled: { net: bigint; tax: bigint } | null;
};
export type OutlookDeal = Sale & {
  outstanding: bigint | null;
  orders: OutlookOrder[];
  recurringNet: bigint;
  advance: bigint;
  remainingCost: bigint;
  purchases: {
    amount: bigint;
    cashAmount?: bigint;
    due: CalendarDate | null;
    partnerId: string | null;
  }[];
};
export type OutlookProspect = Sale & { amount: bigint | null };
export type OutlookRound = {
  item: Item;
  partnerId: string;
  allocations: { dealId: string; amount: bigint }[];
  draft?: boolean;
  date: CalendarDate;
  due: CalendarDate | null;
  net: bigint;
  total: bigint;
  accountId: string | null;
  segmentId: string | null;
};
export type SalesOutlookInput = {
  deals: OutlookDeal[];
  prospects: OutlookProspect[];
  rounds: OutlookRound[];
  today: CalendarDate;
  from: CalendarDate;
  through: CalendarDate;
  fiscalYears: readonly ReportFiscalYear[];
  taxRules: readonly TaxRateRule[];
  salesAccountId: string | null;
  costAccountId: string | null;
};

const layers = {
  order: ["outlook:order", "受注済みの案件"],
  recurring: ["outlook:recurring", "定期請求"],
  prospect: ["outlook:prospect", "商談中の案件"],
  orderCost: ["outlook:order-cost", "受注した案件の原価"],
} as const;
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const positive = (n: bigint) => (n > 0n ? n : 0n);

/** Keep each order's own tax ratio. Compare fractions without converting yen into numbers. */
function distributeTax(parts: { net: bigint; basis: bigint; tax: bigint }[]) {
  let numerator = 0n,
    denominator = 1n;
  const fractions = parts.map((part) => {
    const base = part.basis || 1n;
    const value = part.net * part.tax;
    part.tax = value / base;

    const rest = value % base;
    numerator = numerator * base + rest * denominator;
    denominator *= base;
    // Reduce before adding the next fraction, including when many orders have the same basis.
    let a = numerator;
    let b = denominator;
    while (b !== 0n) [a, b] = [b, a % b];
    numerator /= a;
    denominator /= a;
    return { part, rest, base };
  });
  let extra = numerator / denominator;
  fractions.sort((a, b) => {
    const diff = b.rest * a.base - a.rest * b.base;
    return diff < 0n ? -1 : diff > 0n ? 1 : 0;
  });
  for (const { part } of fractions) {
    if (extra === 0n) break;
    part.tax++;
    extra--;
  }
}

function splitOrders(deal: OutlookDeal, rules: readonly TaxRateRule[], today: CalendarDate) {
  const target = positive((deal.outstanding ?? 0n) - deal.recurringNet);
  const fallback = deal.due ?? deal.expectedOn;
  if (!deal.orders.length) {
    const rate = resolveTaxRule("sales_10", fallback ?? today, rules)?.ratePercent ?? 0;
    return [{ date: fallback, net: target, tax: (target * BigInt(rate)) / 100n }];
  }
  const parts = deal.orders
    .map((order) => ({
      date: order.due ?? fallback,
      net: order.unbilled?.net ?? 0n,
      basis: order.unbilled?.net ?? order.amount,
      tax: order.unbilled?.tax ?? order.tax,
      detailed: order.unbilled !== null,
    }))
    .sort((a, b) => (a.date ?? "~").localeCompare(b.date ?? "~"));
  let rest = target - parts.reduce((sum, part) => sum + part.net, 0n);
  for (const part of parts) {
    if (rest > 0n && !part.detailed) {
      part.net = min(rest, part.basis);
      rest -= part.net;
    } else if (rest < 0n) {
      const cut = min(-rest, part.net);
      part.net -= cut;
      rest += cut;
    }
  }
  // A credit or a price change on an issued invoice can leave more than the open lines.
  if (rest > 0n) {
    const basis = deal.orders.reduce((sum, order) => sum + order.amount, 0n);
    const tax = deal.orders.reduce((sum, order) => sum + order.tax, 0n);
    parts.push({ date: fallback, net: rest, basis, tax, detailed: false });
  }
  distributeTax(parts);
  return parts;
}

export function buildSalesOutlook(input: SalesOutlookInput) {
  const { today, from, through, fiscalYears } = input;
  const undated = { count: 0, amount: 0n, cost: 0n };
  const prospectsWithoutDate = { count: 0, amount: 0n };
  const movements: CashPlanMovement[] = [];
  const sales: { partnerId: string; month: string }[] = [];
  const costs: { partnerId: string; month: string }[] = [];
  const month = (date: CalendarDate | null) => {
    const key = date?.slice(0, 7);
    return key && key >= from.slice(0, 7) && key <= through.slice(0, 7) ? key : null;
  };
  const profit = (date: CalendarDate, net: bigint, total: bigint) => {
    const year =
      fiscalYears.find((y) => y.startDate <= date && date <= y.endDate) ?? fiscalYears.at(-1);
    return year?.accountingMethod === "tax_exclusive" && year.consumptionTax !== "exempt"
      ? net
      : total;
  };
  function add(
    layer: Layer,
    item: Item,
    date: CalendarDate | null,
    due: CalendarDate | null,
    amount: bigint,
    earnings: bigint,
    accountId: string | null,
    segmentId: string | null = null,
  ) {
    const profitMonth = month(date);
    const cashMonth = month(due);
    if (!profitMonth && !cashMonth) return;
    const [key, name] = layers[layer];
    movements.push({
      key,
      name,
      layer,
      item,
      profitMonth,
      cashMonth,
      amount,
      profit: earnings,
      accountId,
      segmentId,
      assumptionId: null,
    });
  }
  const recurringByDeal = new Map<string, Map<string, bigint>>();
  const advances = new Map(input.deals.map((deal) => [deal.item.id, deal.advance]));
  for (const round of input.rounds) {
    const pastDraft = round.draft && round.date.slice(0, 7) < today.slice(0, 7);
    const date = pastDraft ? today : round.date;
    const due = pastDraft && round.due && round.due < today ? today : round.due;
    const assigned = round.allocations.reduce((sum, part) => sum + part.amount, 0n);
    const cashShares = allocateYen(round.total, [
      ...round.allocations.map((part) => part.amount),
      positive(round.net - assigned),
    ]);
    let cash = round.total;
    for (const [index, part] of round.allocations.entries()) {
      const advance = advances.get(part.dealId) ?? 0n;
      const deduction = min(advance, cashShares[index]!);
      cash -= deduction;
      advances.set(part.dealId, advance - deduction);
    }
    add(
      "recurring",
      { ...round.item, date },
      date,
      due,
      cash,
      profit(date, round.net, round.total),
      round.accountId ?? input.salesAccountId,
      round.segmentId,
    );
    const key = month(date);
    if (key) sales.push({ partnerId: round.partnerId, month: key });
    for (const part of round.allocations) {
      if (part.amount === 0n) continue;
      const monthly = recurringByDeal.get(part.dealId) ?? new Map<string, bigint>();
      const period = date.slice(0, 7);
      monthly.set(period, (monthly.get(period) ?? 0n) + part.amount);
      recurringByDeal.set(part.dealId, monthly);
    }
  }
  for (const deal of input.deals) {
    let advance = advances.get(deal.item.id) ?? 0n;
    const parts = splitOrders(deal, input.taxRules, today);
    if (deal.outstanding === null && !deal.orders.length) undated.count++;
    const monthly = recurringByDeal.get(deal.item.id) ?? new Map<string, bigint>();
    const visibleRecurring = [...monthly.values()].reduce((sum, net) => sum + net, 0n);
    let unknown = 0n;
    for (const part of parts) {
      if (part.net <= 0n) continue;
      const total = part.net + part.tax;
      const deduction = min(advance, total);
      advance -= deduction;
      if (!part.date) {
        undated.count++;
        undated.amount += part.net;
        unknown += part.net;
        continue;
      }
      const overdue = part.date < today;
      const date = overdue ? today : part.date;
      const key = date.slice(0, 7);
      monthly.set(key, (monthly.get(key) ?? 0n) + part.net);
      const item: Item = {
        ...deal.item,
        date: part.date,
        ...(overdue ? { note: "overdue" as const } : {}),
      };
      add(
        "order",
        item,
        date,
        defaultDueDate("invoice", date, deal.terms),
        total - deduction,
        profit(date, part.net, total),
        input.salesAccountId,
      );
      if (deal.partnerId && month(date))
        sales.push({ partnerId: deal.partnerId, month: date.slice(0, 7) });
    }
    if (!deal.remainingCost) continue;
    const future = positive(deal.recurringNet - visibleRecurring);
    if (!monthly.size && !unknown && !future) {
      const fallback = deal.due ?? deal.expectedOn;
      if (fallback) monthly.set((fallback < today ? today : fallback).slice(0, 7), 1n);
      else unknown = 1n;
    }
    const periods = [...monthly.keys()].sort();
    // Keep both excluded portions in the denominator when distributing the last yen.
    const weights = [...periods.map((key) => monthly.get(key)!), unknown, future];
    const expenses = allocateYen(deal.remainingCost, weights);
    undated.cost += expenses[periods.length]!;
    let rest = deal.remainingCost;
    for (const purchase of deal.purchases) {
      if (!purchase.due) continue;
      const amount = min(rest, purchase.amount);
      if (!amount) continue;
      rest -= amount;
      const cashAmount =
        purchase.cashAmount === undefined || purchase.amount === 0n
          ? amount
          : (purchase.cashAmount * amount) / purchase.amount;
      const due = purchase.due < today ? today : purchase.due;
      add(
        "orderCost",
        { ...deal.item, date: purchase.due },
        null,
        due,
        -cashAmount,
        0n,
        input.costAccountId,
      );
      if (purchase.partnerId && month(due))
        costs.push({ partnerId: purchase.partnerId, month: due.slice(0, 7) });
    }
    const payments = allocateYen(rest, weights);
    for (const [index, key] of periods.entries()) {
      const date = `${key}-01` as CalendarDate;
      if (!month(date)) continue;
      const due = monthPeriodEnd(`${shiftPlanMonth(key, 1)}-01` as CalendarDate, 1);
      const expense = expenses[index]!;
      const payment = payments[index]!;
      if (expense || payment)
        add(
          "orderCost",
          { ...deal.item, date },
          date,
          due,
          -payment,
          -expense,
          input.costAccountId,
        );
    }
  }
  for (const prospect of input.prospects) {
    if (prospect.amount === null || !prospect.expectedOn || prospect.expectedOn < today) {
      prospectsWithoutDate.count++;
      prospectsWithoutDate.amount += prospect.amount ?? 0n;
      continue;
    }
    const date = prospect.due && prospect.due >= today ? prospect.due : prospect.expectedOn;
    const rate = resolveTaxRule("sales_10", date, input.taxRules)?.ratePercent ?? 0;
    const total = prospect.amount + (prospect.amount * BigInt(rate)) / 100n;
    add(
      "prospect",
      { ...prospect.item, date },
      date,
      defaultDueDate("invoice", date, prospect.terms),
      total,
      profit(date, prospect.amount, total),
      input.salesAccountId,
    );
  }
  return { movements, undated, prospectsWithoutDate, sales, costs };
}
