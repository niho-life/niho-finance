import type { Money } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { SettingsError } from "./errors";
import type { Invoice } from "./prisma";

export type BillingSource = Pick<Invoice, "id" | "docType" | "sourceInvoiceId" | "total">;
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
      consolidationSources: {
        orderBy: { position: "asc" },
        select: { sourceId: true, basisAmount: true, source: { select: { total: true } } },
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
    const links = invoice.consolidationSources;
    const shares = allocateInvoiceAmount(
      invoice.total,
      links.map((link) => link.basisAmount ?? link.source.total),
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
) {
  if (!sources.length) return;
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
    throw new SettingsError("請求額が元の書類の残りの額を超えています。請求額を確認してください", {
      field: "lines",
    });
  }
}
