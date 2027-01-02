// Requires features: deal-profit
import { Prisma } from "../prisma";
import { restoreProfitLinks, addDealLink, lockTargets } from "../deal-links";
import { canHandleDealProfit } from "../users";
import type { Feature } from "./types";

import { hourDeals } from "../open-deals";
import { orderDocuments } from "../order-documents";
import { lockProfitWrite } from "../deal-orders";
import { readProfitSources } from "../deal-profit";
import type { Db } from "../audit";

async function enabled(db: Db) {
  const company = await db.company.findFirst({
    select: { customersEnabled: true, dealProfitEnabled: true },
    orderBy: { createdAt: "asc" },
  });
  return company?.customersEnabled && company.dealProfitEnabled;
}
export const dealProfit: Feature = {
  keys: ["dealProfit"],
  orderDocuments,
  async customerEraseCounts(db, { dealIds }) {
    const where = { dealId: { in: dealIds } };
    const [orders, items, links] = await Promise.all([
      db.dealOrder.count({ where }),
      db.dealItem.count({ where }),
      db.dealLink.findMany({
        where,
        select: {
          invoiceId: true,
          purchaseOrderId: true,
          recurringInvoiceId: true,
          journalEntryId: true,
        },
      }),
    ]);
    const documents = new Set(
      links.flatMap((l) => [l.invoiceId, l.purchaseOrderId, l.recurringInvoiceId].filter(Boolean)),
    ).size;
    const entries = new Set(links.map((l) => l.journalEntryId).filter(Boolean)).size;
    return { orders, items, documents, entries };
  },
  async onCustomerErase(tx, { dealIds }) {
    const where = { dealId: { in: dealIds } };
    const revision = { increment: 1 };
    await tx.dealOrder.updateMany({
      where,
      data: { title: "消去済みの案件", orderNumber: null, note: null, revision },
    });
    if (dealIds.length)
      await tx.$executeRaw`UPDATE deal_order SET lines = (
        SELECT jsonb_agg(jsonb_set(line, '{name}', '"（消去済み）"') ORDER BY n)
        FROM jsonb_array_elements(lines) WITH ORDINALITY AS t(line, n)
      ) WHERE lines IS NOT NULL AND deal_id IN (${Prisma.join(dealIds)})`;
    await tx.dealItem.updateMany({ where, data: { description: "（消去済み）", revision } });
    const ids = [
      ...dealIds,
      ...(await tx.dealOrder.findMany({ where, select: { id: true } })).map((r) => r.id),
      ...(await tx.dealItem.findMany({ where, select: { id: true } })).map((r) => r.id),
    ];
    await tx.integrationRequest.updateMany({
      where: { entityId: { in: ids } },
      data: { response: Prisma.DbNull },
    });
  },
  claimDeals: {
    async list(db) {
      if (!(await enabled(db))) return null;
      return (await hourDeals(db))
        .filter((d) => d.open)
        .map(({ id, title, customerName }) => ({ id, title, customer: customerName }));
    },
    async names(db, ids) {
      if (!ids.length || !(await enabled(db))) return [];
      const rows = await db.deal.findMany({
        where: { id: { in: ids }, deletedAt: null, customer: { deletedAt: null } },
        select: { id: true, title: true, customer: { select: { name: true } } },
      });
      return rows.map(({ id, title, customer }) => ({ id, title, customer: customer.name }));
    },
    lock: (tx, dealIds, actor) => lockProfitWrite(tx, dealIds, { actor }, "claim"),
    async attach(tx, { dealId, entryId, actor, userId }) {
      const ref = { id: entryId, kind: "journal" as const, amount: null, purchaseOrderId: null };
      await lockTargets(tx, [ref]);
      const data = await readProfitSources(tx, undefined, [entryId]);
      if (!data.deals.some((d) => d.id === dealId)) return;
      const target = data.targets.get(data.root(entryId));
      if (target?.candidate && target.kind === "journal")
        await addDealLink(tx, data, target, dealId, ref, actor, userId);
    },
  },
  onDealRestore: restoreProfitLinks,
  async openWork(db) {
    const count = await db.deal.count({
      where: {
        deletedAt: null,
        customer: { deletedAt: null },
        AND: [
          { OR: [{ stage: { kind: "won" } }, { dealOrders: { some: { deletedAt: null } } }] },
          {
            OR: [
              { dealPlan: null },
              { dealPlan: { deletedAt: { not: null } } },
              { dealPlan: { completedOn: null } },
            ],
          },
        ],
      },
    });
    return { dealProfit: count };
  },
  async backupDenial(db, user) {
    if (canHandleDealProfit(user)) return null;
    const company = await db.company.findFirst({
      select: { dealProfitEnabled: true, customersEnabled: true },
      orderBy: { createdAt: "asc" },
    });
    if (
      (company?.customersEnabled && company.dealProfitEnabled) ||
      (await db.dealOrder.count()) ||
      (await db.dealLink.count()) ||
      (await db.dealItem.count()) ||
      (await db.dealPlan.count())
    )
      return "全データの控えには案件の収支を扱う権限が必要です";
    return null;
  },
};
