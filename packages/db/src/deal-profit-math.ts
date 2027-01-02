import {
  DEAL_PROFIT_EXCLUDED_CODES,
  INPUT_TAX_ACCOUNT_CODE,
  accrualReversalSourceId,
} from "@niho-finance/ledger";
import { allocateYen } from "@niho-finance/reports";

export type Share = { dealId: string | null; weight: bigint };
export type Mark = { dealId: string; amount: bigint | null; basisAmount: bigint | null };
export type Split = { shares: Share[]; needsReview: boolean };
export const unassigned: Split = { shares: [{ dealId: null, weight: 1n }], needsReview: false };
export const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);
const positive = (value: bigint) => (value > 0n ? value : 0n);

export function allocate(total: bigint, shares: Share[]) {
  const parts = allocateYen(
    total,
    shares.map((s) => s.weight),
  );
  return shares.map(({ dealId }, i) => ({ dealId, amount: parts[i]! }));
}

type Period = { consumptionTax: string; accountingMethod: string };
type Line = {
  account: { kind: string; code: string };
  side: string;
  amount: bigint;
  taxAmount: bigint;
};
export function entryAmounts(period: Period, lines: Line[]) {
  const exempt = period.consumptionTax === "exempt";
  const exclusive = !exempt && period.accountingMethod === "tax_exclusive";
  let sales = 0n,
    netSales = 0n,
    cost = 0n,
    netCost = 0n,
    grossCost = 0n;
  let hasSales = false,
    hasCost = false;
  for (const line of lines) {
    const { kind, code } = line.account;
    const debit = line.side === "debit" ? 1n : -1n;
    const net = exclusive ? line.amount : line.amount - line.taxAmount;
    const value = exempt ? line.amount : net;
    if (kind === "revenue") {
      hasSales = true;
      sales -= debit * value;
      netSales -= debit * net;
    } else if (kind === "expense" && !DEAL_PROFIT_EXCLUDED_CODES.has(code)) {
      hasCost = true;
      cost += debit * value;
      netCost += debit * net;
      grossCost += debit * line.amount;
    } else if (exclusive && code === INPUT_TAX_ACCOUNT_CODE) grossCost += debit * line.amount;
  }
  return { sales, netSales, cost, netCost, grossCost, hasSales, hasCost };
}

type Entry = {
  id: string;
  sourceKind: string;
  sourceId: string | null;
  reversalOfId: string | null;
  replacedById: string | null;
  entryDate: Date;
  no: number;
};
export function journalGroups<T extends Entry>(entries: T[], connections: string[][]) {
  const edges = new Map<string, string[]>();
  const wallets = new Map<string, string>();
  const accruals = new Map(entries.map((e) => [accrualReversalSourceId(e.id), e.id]));
  const byId = new Map(entries.map((e) => [e.id, e]));
  function join(a: string, b: string | null | undefined) {
    if (!b || !byId.has(a) || !byId.has(b)) return;
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const list = edges.get(from) ?? [];
      list.push(to);
      edges.set(from, list);
    }
  }
  for (const e of entries) {
    join(e.id, e.reversalOfId);
    join(e.id, e.replacedById);
    if (e.sourceId) {
      join(e.id, accruals.get(e.sourceId));
      if (e.sourceKind === "wallet_txn") {
        join(e.id, wallets.get(e.sourceId));
        wallets.set(e.sourceId, e.id);
      }
    }
  }
  for (const ids of connections) for (const id of ids.slice(1)) join(ids[0]!, id);
  const groups = new Map<string, T[]>();
  for (const e of entries) {
    if (groups.has(e.id)) continue;
    const group: T[] = [];
    const queue = [e.id];
    while (queue.length) {
      const id = queue.pop()!;
      if (groups.has(id)) continue;
      groups.set(id, group);
      group.push(byId.get(id)!);
      for (const next of edges.get(id) ?? []) queue.push(next);
    }
    group.sort(
      (a, b) =>
        a.entryDate.getTime() - b.entryDate.getTime() || a.no - b.no || a.id.localeCompare(b.id),
    );
  }
  return groups;
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

// 同じ案件をまとめてから端数を配る。残りの比率は整数の共通分母で保つ。
function combine(parts: { split: Split; numerator: bigint; denominator: bigint }[]): Split {
  const weights = new Map<string | null, bigint>();
  let common = 1n;
  const terms = parts
    .filter((p) => p.numerator > 0n && p.denominator > 0n)
    .map((p) => {
      const divisor = p.denominator * sum(p.split.shares.map((s) => s.weight));
      common = (common / gcd(common, divisor)) * divisor;
      return { ...p, divisor };
    });
  for (const { split, numerator, divisor } of terms) {
    for (const { dealId, weight } of split.shares) {
      weights.set(dealId, (weights.get(dealId) ?? 0n) + weight * numerator * (common / divisor));
    }
  }
  const shares = Array.from(weights, ([dealId, weight]) => ({ dealId, weight })).filter(
    (s) => s.weight > 0n,
  );
  if (!shares.length) return unassigned;
  const scale = shares.reduce((n, s) => gcd(n, s.weight), 0n);
  return {
    shares: shares.map((s) => ({ ...s, weight: s.weight / scale })),
    needsReview: terms.some((p) => p.split.needsReview),
  };
}

export function splitAmount(marks: Mark[], current: bigint, inherited: Split = unassigned): Split {
  const full = marks.find((m) => m.amount === null);
  if (full) return { shares: [{ dealId: full.dealId, weight: 1n }], needsReview: false };
  if (!marks.length) return inherited;
  const basis = marks[0]!.basisAmount!;
  const shares: Share[] = marks.map((m) => ({ dealId: m.dealId, weight: m.amount! }));
  const used = sum(shares.map((s) => s.weight));
  if (inherited === unassigned) {
    if (used < basis) shares.push({ dealId: null, weight: basis - used });
    return { shares, needsReview: marks.some((m) => m.basisAmount !== current) || used > basis };
  }
  const result = combine([
    {
      split: { shares, needsReview: marks.some((m) => m.basisAmount !== current) || used > basis },
      numerator: used,
      denominator: 1n,
    },
    { split: inherited, numerator: positive(basis - used), denominator: 1n },
  ]);
  return result;
}

export type DocumentBasis = {
  id: string;
  total: bigint;
  net: bigint;
  dealOrder?: { dealId: string } | null;
  sourceInvoiceId: string | null;
  recurringInvoiceId: string | null;
  consolidationSources: { sourceId: string; basisAmount: bigint | null }[];
};
export function documentSplits(
  docs: DocumentBasis[],
  marks: Map<string, Mark[]>,
  exempt: boolean | ((doc: DocumentBasis) => boolean),
) {
  const byId = new Map(docs.map((d) => [d.id, d]));
  const cache = new Map<string, Split>();
  const visiting = new Set<string>();
  function resolve(id: string): Split {
    const known = cache.get(id);
    if (known) return known;
    const doc = byId.get(id);
    if (!doc || visiting.has(id)) return unassigned;
    visiting.add(id);
    const gross = typeof exempt === "function" ? exempt(doc) : exempt;
    let inherited = unassigned;
    if (doc.dealOrder)
      inherited = splitAmount(
        [{ dealId: doc.dealOrder.dealId, amount: null, basisAmount: null }],
        0n,
      );
    else if (doc.sourceInvoiceId) inherited = resolve(doc.sourceInvoiceId);
    else if (doc.consolidationSources.length) {
      inherited = combine(
        doc.consolidationSources.flatMap(({ sourceId, basisAmount }) => {
          const source = byId.get(sourceId);
          if (!source || source.total <= 0n) return [];
          return [
            {
              split: resolve(sourceId),
              numerator: (gross ? source.total : source.net) * (basisAmount ?? source.total),
              denominator: source.total,
            },
          ];
        }),
      );
    } else if (doc.recurringInvoiceId)
      inherited = splitAmount(marks.get(doc.recurringInvoiceId) ?? [], 0n);
    const split = splitAmount(marks.get(id) ?? [], gross ? doc.total : doc.net, inherited);
    visiting.delete(id);
    cache.set(id, split);
    return split;
  }
  for (const doc of docs) resolve(doc.id);
  return cache;
}

export function purchaseBalance(
  total: bigint,
  net: bigint,
  paid: bigint,
  attached: bigint,
  exempt: boolean,
) {
  const gross = positive(total - paid - attached);
  return exempt || total === 0n ? gross : (gross * net) / total;
}

export function profitNumbers(input: {
  orders: { amount: bigint; taxAmount: bigint }[];
  won: boolean;
  amount: bigint | null;
  sales: bigint;
  netSales: bigint;
  cost: bigint;
  purchase: bigint;
  plannedCost: bigint | null;
  labour?: bigint;
  plannedLabour?: bigint | null;
  completed: boolean;
  exempt: boolean;
}) {
  const { orders, won, amount, sales, netSales, completed, exempt } = input;
  const net = orders.length ? sum(orders.map((o) => o.amount)) : won ? amount : null;
  const tax = exempt ? sum(orders.map((o) => o.taxAmount)) : 0n;
  const order = net === null ? null : net + tax;
  const remaining = net === null ? null : positive(net - netSales);
  const outstanding = completed
    ? 0n
    : remaining === null
      ? null
      : remaining + (net && exempt ? (remaining * tax) / net : 0n);
  const purchase = completed ? 0n : input.purchase;
  const labour = input.labour ?? 0n;
  const cost = input.cost + labour;
  const gross = sales - cost;
  const forecastSales = outstanding === null ? null : sales + outstanding;
  const base = input.cost + purchase;
  const planned = input.plannedCost !== null && input.plannedCost > base ? input.plannedCost : base;
  const forecastExpenses = completed ? input.cost : planned;
  const forecastLabour =
    !completed && (input.plannedLabour ?? 0n) > labour ? input.plannedLabour! : labour;
  const forecastCost = forecastExpenses + forecastLabour;
  const budgetLabour = input.plannedLabour ?? null;
  const budgetCost = input.plannedCost === null ? null : input.plannedCost + (budgetLabour ?? 0n);
  const forecast = forecastSales === null ? null : forecastSales - forecastCost;
  return {
    order,
    sales,
    cost,
    gross,
    outstanding,
    netOutstanding: completed ? 0n : remaining,
    actualExpenses: input.cost,
    purchase,
    forecastSales,
    forecastCost,
    forecast,
    budget: {
      sales: amount,
      expenses: input.plannedCost,
      labour: budgetLabour,
      cost: budgetCost,
      gross: amount === null || budgetCost === null ? null : amount - budgetCost,
    },
    breakdown: { sales, outstanding, expenses: forecastExpenses, labour: forecastLabour },
  };
}
