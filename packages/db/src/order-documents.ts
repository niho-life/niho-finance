// Requires features: deal-profit
import {
  formatQuantity,
  orderProgress,
  orderQuantities,
  type OrderLine,
  type OrderDocument,
} from "@niho-finance/ledger";
import type { Db } from "./audit";
import { SettingsError } from "./errors";
import type { OrderConnection, OrderDocuments } from "./features/types";
import { Prisma } from "./prisma";
import type { Tx } from "./transaction";

export const quoteBlocked = "この見積書は受注になっています。受注から作ってください";
export function orderLines(value: Prisma.JsonValue): OrderLine[] {
  return Array.isArray(value) ? (value as OrderLine[]) : [];
}
export async function quoteFamilies(db: Db) {
  const quotes = await db.invoice.findMany({
    where: { docType: "quote" },
    select: { id: true, sourceInvoiceId: true },
  });
  const parents = new Map(quotes.map((q) => [q.id, q.sourceInvoiceId]));
  function root(key: string) {
    const seen = new Set<string>();
    while (!seen.has(key)) {
      seen.add(key);
      const parent = parents.get(key);
      if (!parent) break;
      key = parent;
    }
    return key;
  }
  const families = new Map<string, string[]>();
  for (const quote of quotes) {
    const key = root(quote.id);
    const family = families.get(key) ?? [];
    family.push(quote.id);
    families.set(key, family);
  }
  return new Map([...families.values()].flatMap((ids) => ids.map((id) => [id, ids] as const)));
}
export async function quoteFamily(db: Db, id: string) {
  return (await quoteFamilies(db)).get(id) ?? [];
}
export async function orderedQuotes(db: Db, withLines = true) {
  const families = await quoteFamilies(db);
  const orders = await db.dealOrder.findMany({
    where: {
      deletedAt: null,
      quoteId: { not: null },
      ...(withLines && { lines: { not: Prisma.DbNull } }),
    },
    select: { quoteId: true, id: true },
  });
  return new Map(
    orders.flatMap((order) =>
      (families.get(order.quoteId!) ?? []).map((id) => [id, order.id] as const),
    ),
  );
}
export async function quoteOrder(db: Db, id: string) {
  return (await orderedQuotes(db)).get(id) ?? null;
}
export async function lockOrders(tx: Tx, ids: string[]) {
  if (!ids.length) return;
  await tx.$queryRaw`SELECT id FROM deal WHERE id IN (SELECT deal_id FROM deal_order WHERE id IN (${Prisma.join(ids)})) ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM deal_order WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
}
export async function orderRecords(db: Db, ids: string[], excludeId?: string) {
  if (!ids.length) return [];
  const orders = await db.dealOrder.findMany({ where: { id: { in: ids }, deletedAt: null } });
  const documents = await db.invoice.findMany({
    where: {
      id: { not: excludeId },
      OR: [
        { dealOrderId: { in: ids } },
        { consolidationSources: { some: { source: { dealOrderId: { in: ids } } } } },
      ],
    },
    select: {
      id: true,
      number: true,
      docType: true,
      status: true,
      issueDate: true,
      deliveryDate: true,
      lines: true,
      total: true,
      dealOrderId: true,
      consolidationSources: { select: { source: { select: { dealOrderId: true } } } },
    },
    orderBy: [{ issueDate: "desc" }, { id: "desc" }],
  });
  return orders.map((order) => {
    const lines = orderLines(order.lines);
    const docs = documents
      .filter(
        (doc) =>
          doc.dealOrderId === order.id ||
          doc.consolidationSources.some((s) => s.source.dealOrderId === order.id),
      )
      .map((doc) => ({ ...doc, lines: doc.lines as OrderDocument["lines"] }));
    return { order, lines, documents: docs, progress: orderProgress(lines, docs) };
  });
}
async function connections(db: Db, { orderId, sourceIds }: OrderConnection) {
  const sources = sourceIds.length
    ? await db.invoice.findMany({
        where: { id: { in: sourceIds } },
        select: { id: true, docType: true, dealOrderId: true },
      })
    : [];
  const ids = new Set(orderId ? [orderId] : []);
  for (const source of sources) if (source.dealOrderId) ids.add(source.dealOrderId);
  return { ids: [...ids], sources };
}
export const orderDocuments: OrderDocuments = {
  quoteOrder,
  orderedQuotes,
  async lock(tx, connection) {
    const { ids } = await connections(tx, connection);
    await lockOrders(tx, ids);
  },
  async quantities(db, ids, type, excludeId) {
    return (await orderRecords(db, ids, excludeId)).flatMap((r) =>
      orderQuantities(r.progress, type),
    );
  },
  async check(tx, connection, doc) {
    const { ids, sources } = await connections(tx, connection);
    if (doc.docType === "invoice" || doc.docType === "delivery") {
      const quotes = sources.filter((s) => s.docType === "quote");
      if (quotes.length) {
        const ordered = await orderedQuotes(tx);
        if (quotes.some((s) => ordered.has(s.id))) throw new SettingsError(quoteBlocked);
      }
    }
    if (!ids.length && !doc.lines.some((l) => l.orderLineId)) return;
    const records = await orderRecords(tx, ids, doc.id);
    const rows = new Map(records.flatMap((r) => r.progress.rows.map((row) => [row.line.id, row])));
    const used = new Map<string, bigint>();
    if (
      ids.length !== records.length ||
      (ids.length && (!["invoice", "delivery"].includes(doc.docType) || !rows.size))
    )
      throw new SettingsError("受注を選び直してください");
    doc.lines.forEach((line, index) => {
      const id = line.orderLineId;
      if (!id) return;
      const row = rows.get(id);
      const field = "lines." + index + ".quantity";
      if (!row || line.kind !== "amount")
        throw new SettingsError("受注の明細を選び直してください", { field });
      const remaining =
        (doc.docType === "delivery" ? row.deliveryRemaining : row.billingRemaining) -
        (used.get(id) ?? 0n);
      if ((line.quantity ?? 0n) > remaining)
        throw new SettingsError(
          row.line.name + " の残りは " + formatQuantity(remaining) + " です",
          { field },
        );
      used.set(id, (used.get(id) ?? 0n) + (line.quantity ?? 0n));
    });
    if (ids.length && !used.size)
      throw new SettingsError("受注の明細を 1 行以上入れてください", { field: "lines" });
  },
};
