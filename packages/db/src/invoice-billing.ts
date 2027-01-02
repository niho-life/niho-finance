import { formatYen, type Money } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { SettingsError } from "./errors";
import type { Invoice } from "./prisma";

export type BillingSource = Pick<
  Invoice,
  | "id"
  | "docType"
  | "sourceInvoiceId"
  | "dealOrderId"
  | "total"
  | "pricesIncludeTax"
  | "subtotalByRate"
> & { lines?: unknown };
export type BillingAmounts = Pick<Invoice, "total" | "pricesIncludeTax"> & {
  subtotalByRate: unknown;
  lines?: unknown;
};
export type BillingBasis = { source: BillingSource; amount: Money };
type SourceLink = Pick<Invoice, "id" | "docType" | "sourceInvoiceId">;

export async function billingQuotes(db: Db) {
  return db.invoice.findMany({
    where: { docType: "quote" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, sourceInvoiceId: true, total: true, status: true },
  });
}

export function billingSourceFamily(
  source: SourceLink,
  parents: ReadonlyMap<string, string | null>,
) {
  const ids = [source.id];
  let parent = source.sourceInvoiceId;
  while (parent && parents.has(parent) && !ids.includes(parent)) {
    ids.push(parent);
    parent = parents.get(parent) ?? null;
  }
  return ids;
}

export function allocateInvoiceAmount(total: Money, weights: readonly Money[]): Money[] {
  const denominator = weights.reduce((sum, weight) => sum + weight, 0n);
  if (denominator <= 0n) return weights.map(() => 0n);
  const result = weights.map((weight) => (total * weight) / denominator);
  let remainder = total - result.reduce((sum, value) => sum + value, 0n);
  const fractions = weights
    .map((weight, index) => ({ index, remainder: (total * weight) % denominator }))
    .sort((a, b) =>
      a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
    );
  for (const part of fractions) {
    if (remainder === 0n) break;
    result[part.index] = (result[part.index] ?? 0n) + 1n;
    remainder -= 1n;
  }
  return result;
}

/** Only the tax rounding difference is excluded when the full net bases are unchanged. */
export function invoiceRoundingDifference(
  sources: readonly BillingBasis[],
  target: BillingAmounts,
): Money {
  if (
    sources.length < 2 ||
    target.pricesIncludeTax ||
    sources.some(({ source, amount }) => source.pricesIncludeTax || amount !== source.total)
  )
    return 0n;
  function bases(value: unknown): Map<string, { rate: unknown; amount: bigint }> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const result = new Map<string, { rate: unknown; amount: bigint }>();
    for (const [code, row] of Object.entries(value as Record<string, unknown>)) {
      if (
        !row ||
        typeof row !== "object" ||
        !("subtotal" in row) ||
        typeof row.subtotal !== "string" ||
        !/^-?\d+$/.test(row.subtotal) ||
        !("ratePercent" in row)
      )
        return null;
      result.set(code, { rate: row.ratePercent, amount: BigInt(row.subtotal) });
    }
    return result;
  }
  const expected = new Map<string, { rate: unknown; amount: bigint }>();
  for (const { source } of sources) {
    const rows = bases(source.subtotalByRate);
    if (!rows) return 0n;
    for (const [code, row] of rows) {
      const previous = expected.get(code);
      if (previous && previous.rate !== row.rate) return 0n;
      expected.set(code, { rate: row.rate, amount: (previous?.amount ?? 0n) + row.amount });
    }
  }
  const actual = bases(target.subtotalByRate);
  if (!actual || actual.size !== expected.size) return 0n;
  for (const [code, row] of expected) {
    const match = actual.get(code);
    if (!match || match.rate !== row.rate || match.amount !== row.amount) return 0n;
  }
  return target.total - sources.reduce((sum, { source }) => sum + source.total, 0n);
}

/** 受注の行（`ordered`）か、受注に無い行だけの税込の合計。 */
function linesTotal(doc: BillingAmounts, ordered: boolean): Money {
  const sums = new Map<string, bigint>();
  for (const line of Array.isArray(doc.lines) ? (doc.lines as unknown[]) : []) {
    if (!line || typeof line !== "object") continue;
    const { taxCategoryCode, amount, orderLineId } = line as unknown as Record<
      string,
      string | undefined
    >;
    if (!taxCategoryCode || !amount || !!orderLineId !== ordered) continue;
    sums.set(taxCategoryCode, (sums.get(taxCategoryCode) ?? 0n) + BigInt(amount));
  }
  const rates = doc.subtotalByRate as Record<string, { ratePercent: number }>;
  let total = 0n;
  for (const [code, sum] of sums)
    total += doc.pricesIncludeTax
      ? sum
      : sum + (sum * BigInt(rates[code]?.ratePercent ?? 0)) / 100n;
  return total;
}

/**
 * 受注につながる書類は、受注の行の数量で上限を確かめる（31 §2.2）。金額の上限を見るのは、残りの書類の分だけ。
 * 受注につながる書類に足した行の分と、端数処理を 1 回にまとめた数円の差は、超過に数えない。
 */
function withoutOrderLines(
  target: BillingAmounts,
  others: readonly BillingBasis[],
  linked: readonly BillingSource[],
): Money {
  const rest = target.total - linesTotal(target, true);
  const limit = others.reduce((sum, { amount }) => sum + amount, 0n);
  if (rest <= limit) return rest;
  const extras = linked.reduce((sum, source) => sum + linesTotal(source, false), 0n);
  const rates = Object.keys(target.subtotalByRate as object).length;
  const allowance = extras + BigInt((others.length + linked.length + 1) * rates);
  return rest - allowance > limit ? rest - allowance : limit;
}

/** 無効でない請求書を 1 通でも作った書類。 */
export async function billedSources(db: Db, ids: readonly string[]): Promise<Set<string>> {
  const sourceId = { in: [...ids] };
  const invoices = await db.invoice.findMany({
    where: {
      docType: "invoice",
      status: { not: "void" },
      OR: [{ sourceInvoiceId: sourceId }, { consolidationSources: { some: { sourceId } } }],
    },
    select: { sourceInvoiceId: true, consolidationSources: { select: { sourceId: true } } },
  });
  return new Set(
    invoices.flatMap((invoice) => [
      ...(invoice.sourceInvoiceId ? [invoice.sourceInvoiceId] : []),
      ...invoice.consolidationSources.map((link) => link.sourceId),
    ]),
  );
}

interface BillingCapacity {
  root: string;
  billed: Money;
  rootRemaining: Money;
  remaining: Money;
}

export async function loadBillingCapacity(
  db: Db,
  sources: readonly BillingSource[],
  excludeId?: string,
): Promise<Map<string, BillingCapacity>> {
  if (!sources.length) return new Map();
  const quotes = await billingQuotes(db);
  const parents = new Map(quotes.map((quote) => [quote.id, quote.sourceInvoiceId]));
  const rootOf = (source: SourceLink) => billingSourceFamily(source, parents).at(-1) ?? source.id;
  const rootIdBySource = new Map(sources.map((source) => [source.id, rootOf(source)]));
  const roots = new Set(rootIdBySource.values());
  const rootLimits = new Map<string, Money>();
  const relevantQuoteIds = [];
  for (const quote of quotes) {
    const root = rootOf({ ...quote, docType: "quote" });
    if (!roots.has(root)) continue;
    relevantQuoteIds.push(quote.id);
    rootIdBySource.set(quote.id, root);
    if (quote.id === root || quote.status === "issued" || quote.status === "sent") {
      rootLimits.set(root, quote.total);
    }
  }
  if (relevantQuoteIds.length) {
    const deliveries = await db.invoice.findMany({
      where: { docType: "delivery", sourceInvoiceId: { in: relevantQuoteIds } },
      select: { id: true, sourceInvoiceId: true },
    });
    for (const delivery of deliveries) {
      const root = rootIdBySource.get(delivery.sourceInvoiceId ?? "");
      if (root) rootIdBySource.set(delivery.id, root);
    }
  }
  const family = [...rootIdBySource.keys()];
  const consumers = await db.invoice.findMany({
    where: {
      docType: "invoice",
      advance: false,
      status: { not: "void" },
      ...(excludeId ? { id: { not: excludeId } } : {}),
      OR: [
        { sourceInvoiceId: { in: family } },
        { consolidationSources: { some: { sourceId: { in: family } } } },
      ],
    },
    select: {
      sourceInvoiceId: true,
      total: true,
      pricesIncludeTax: true,
      subtotalByRate: true,
      lines: true,
      consolidationSources: {
        orderBy: { position: "asc" },
        select: {
          sourceId: true,
          basisAmount: true,
          source: {
            select: {
              id: true,
              docType: true,
              sourceInvoiceId: true,
              dealOrderId: true,
              total: true,
              pricesIncludeTax: true,
              subtotalByRate: true,
              lines: true,
            },
          },
        },
      },
    },
  });
  const bySource = new Map<string, Money>();
  const byRoot = new Map<string, Money>();
  function include(id: string, amount: Money) {
    const root = rootIdBySource.get(id);
    if (!root) return;
    bySource.set(id, (bySource.get(id) ?? 0n) + amount);
    byRoot.set(root, (byRoot.get(root) ?? 0n) + amount);
  }
  for (const invoice of consumers) {
    if (invoice.sourceInvoiceId) include(invoice.sourceInvoiceId, invoice.total);
    const links = invoice.consolidationSources.filter(({ source }) => !source.dealOrderId);
    if (!links.length) continue;
    const bases = links.map((link) => ({
      source: link.source,
      amount: link.basisAmount ?? link.source.total,
    }));
    const charge =
      links.length < invoice.consolidationSources.length
        ? withoutOrderLines(
            invoice,
            bases,
            invoice.consolidationSources.map((l) => l.source).filter((s) => s.dealOrderId),
          )
        : invoice.total - invoiceRoundingDifference(bases, invoice);
    const shares = allocateInvoiceAmount(
      charge,
      bases.map(({ amount }) => amount),
    );
    links.forEach((link, index) => include(link.sourceId, shares[index] ?? 0n));
  }
  return new Map(
    sources.map((source) => {
      const root = rootOf(source);
      const billed = byRoot.get(root) ?? 0n;
      const rootRemaining = (rootLimits.get(root) ?? source.total) - billed;
      const documentRemaining = source.total - (bySource.get(source.id) ?? 0n);
      const available = documentRemaining < rootRemaining ? documentRemaining : rootRemaining;
      return [
        source.id,
        { root, billed, rootRemaining, remaining: available > 0n ? available : 0n },
      ];
    }),
  );
}

export async function assertInvoiceBillingCapacity(
  db: Db,
  sources: readonly BillingBasis[],
  total: Money,
  excludeId?: string,
  target?: BillingAmounts,
) {
  const others = sources.filter(({ source }) => !source.dealOrderId);
  if (!others.length) return;
  if (others.length < sources.length) {
    if (!target) throw new Error("The lines are required when an order is one of the sources");
    total = withoutOrderLines(
      target,
      others,
      sources.map(({ source }) => source).filter((s) => s.dealOrderId),
    );
    sources = others;
  } else if (target) total -= invoiceRoundingDifference(sources, target);
  const budgets = await loadBillingCapacity(
    db,
    sources.map(({ source }) => source),
    excludeId,
  );
  const shares =
    sources.length === 1
      ? [total]
      : allocateInvoiceAmount(
          total,
          sources.map(({ amount }) => amount),
        );
  const combined = new Map<string, Money>();
  if (
    shares.reduce((sum, amount) => sum + amount, 0n) !== total ||
    sources.some(({ source }, index) => {
      const budget = budgets.get(source.id);
      const amount = shares[index] ?? 0n;
      if (!budget || amount > budget.remaining) return true;
      const reserved = (combined.get(budget.root) ?? 0n) + amount;
      combined.set(budget.root, reserved);
      return reserved > budget.rootRemaining;
    })
  ) {
    const available = new Map<string, Money>();
    for (const budget of budgets.values()) {
      const sum = (available.get(budget.root) ?? 0n) + budget.remaining;
      available.set(budget.root, sum < budget.rootRemaining ? sum : budget.rootRemaining);
    }
    const remaining = [...available.values()].reduce(
      (sum, amount) => sum + (amount > 0n ? amount : 0n),
      0n,
    );
    throw new SettingsError(
      `請求額が元の書類の残りの額を超えています。残りは ${formatYen(remaining)} 円です`,
      {
        field: "lines",
      },
    );
  }
}
