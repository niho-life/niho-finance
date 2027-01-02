// Requires features: deal-profit
import { Prisma } from "../prisma";
import { restoreProfitLinks, addDealLink, lockTargets } from "../deal-links";
import { canHandleDealProfit, resolveUserAccess } from "../users";
import { dealFeeState } from "../deal-fee-math";
import { fromDbDate, todayInJapan } from "../dates";
import { addDays } from "@niho-finance/ledger";
import type { ActionItem } from "../action-center";
import type { Feature } from "./types";

import { hourDeals } from "../open-deals";
import { orderDocuments } from "../order-documents";
import { lockProfitWrite } from "../deal-orders";
import { readProfitSources } from "../deal-profit";
import type { Db } from "../audit";

/** The sender is expected every week; a late run must not raise an alert (33 §3.2). */
const SYNC_GRACE_DAYS = 10;

async function enabled(db: Db) {
  const company = await db.company.findFirst({
    select: { customersEnabled: true, dealProfitEnabled: true },
    orderBy: { createdAt: "asc" },
  });
  return company?.customersEnabled && company.dealProfitEnabled;
}
export const dealProfit: Feature = {
  keys: ["dealProfit"],
  async dealDueDate(db) {
    if (!(await enabled(db))) return;
    return {
      join: Prisma.sql`LEFT JOIN deal_plan p ON p.deal_id = d.id AND p.deleted_at IS NULL`,
      date: Prisma.sql`p.due_on`,
    };
  },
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
    await tx.dealFeeResult.updateMany({ where, data: { label: null, revision } });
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
  async *actions(db, today, options) {
    const id = options.customerActorId;
    if (!id || !(await enabled(db))) return;
    const user = await db.user.findUnique({ where: { id }, select: { email: true } });
    if (!user) return;
    const access = await resolveUserAccess(db, user.email);
    if (
      access.state !== "registered" ||
      !canHandleDealProfit({ ...access.user, payrollOnly: access.payrollOnly })
    )
      return;
    const fees = await db.dealFee.findMany({
      where: {
        deletedAt: null,
        deal: { deletedAt: null, customer: { deletedAt: null, erasedAt: null } },
      },
      include: {
        deal: {
          select: {
            title: true,
            customer: { select: { name: true } },
            dealPlan: true,
            dealFeeResults: {
              where: { deletedAt: null },
              include: { invoice: { select: { status: true } } },
            },
          },
        },
      },
    });
    const items: ActionItem[] = [];
    for (const fee of fees) {
      const { deal, dealId, receivedAt, endOn } = fee;
      const states = deal.dealFeeResults.map((row) => dealFeeState(row, fee.rateBp));
      const add = (kind: string, status: string, label = "内容を確認") => {
        items.push({
          key: `deal_fee:${dealId}:${kind}`,
          category: "sales",
          kind: "problem",
          title: deal.title,
          partner: deal.customer.name,
          date: null,
          status,
          label,
          href: `/customers/deals/${dealId}#成果報酬`,
        });
      };
      if (states.some((row) => row.state === "unbilled"))
        add("unbilled", "成果報酬の請求待ち", "請求書を作る");
      if (states.some((row) => row.reviewReason)) add("review", "成果報酬の確認");
      const completed = !deal.dealPlan?.deletedAt && deal.dealPlan?.completedOn;
      if (
        receivedAt &&
        !completed &&
        today > addDays(todayInJapan(receivedAt), SYNC_GRACE_DAYS) &&
        (!endOn || today <= addDays(fromDbDate(endOn), SYNC_GRACE_DAYS))
      )
        add("stopped", "成果の連携が止まっています");
    }
    yield items;
  },
  async openWork(db) {
    const count = await db.deal.count({
      where: {
        deletedAt: null,
        customer: { deletedAt: null },
        AND: [
          {
            OR: [
              { stage: { kind: "won" } },
              { dealOrders: { some: { deletedAt: null } } },
              { dealFee: { deletedAt: null } },
              { dealFeeResults: { some: { deletedAt: null } } },
            ],
          },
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
      (await db.dealPlan.count()) ||
      (await db.dealFee.count()) ||
      (await db.dealFeeResult.count())
    )
      return "全データの控えには案件の収支を扱う権限が必要です";
    return null;
  },
};
