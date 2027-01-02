// Requires features: deal-profit
import { resolveTaxRule } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { features } from "./features";
import {
  billingEnabled,
  canReadBillingCustomer,
  customerSelect,
  customerPartnerId,
  readDealProfit,
  snapshot,
  type readProfitSources,
} from "./deal-profit";
import { allocate, entryAmounts, sum, unassigned } from "./deal-profit-math";
import { billingShares, billingTotals, unbilled } from "./customer-billing-math";
import { listOrders } from "./order-view";
import { loadTaxRules } from "./tax-rules";
import type { CustomerBilling } from "./features/types";

type Sources = Awaited<ReturnType<typeof readProfitSources>>;
type Scope = { customerId: string } | { dealId: string };

async function readBilling(data: Sources, tx: Db, scope: Scope): Promise<CustomerBilling | null> {
  const dealId = "dealId" in scope ? scope.dealId : undefined;
  const customerId =
    "customerId" in scope ? scope.customerId : data.deals.find((d) => d.id === dealId)?.customerId;
  if (!customerId) return null;
  const customer = await tx.customer.findFirst({
    where: { id: customerId, deletedAt: null },
    include: { partner: customerSelect.select.partner },
  });
  if (!customer || !canReadBillingCustomer(customer)) return null;
  const partnerId = customerPartnerId(customer);
  const deals = data.deals.filter(
    (d) => d.customerId === customerId && (!dealId || d.id === dealId),
  );
  const titles = new Map(deals.map((d) => [d.id, d.title]));
  const owners = new Map(data.deals.map((d) => [d.id, d.customerId]));
  const invoiceIds = [...data.byInvoice.values()]
    .filter(
      (i) =>
        i.docType === "invoice" &&
        data.targets.get(i.id)?.split.shares.some((s) => s.dealId && titles.has(s.dealId)),
    )
    .map((i) => i.id);
  const [partners, orders, rules] = await Promise.all([
    tx.partner.findMany({
      select: {
        id: true,
        name: true,
        isActive: true,
        mergedIntoId: true,
        customer: true,
      },
      orderBy: { name: "asc" },
    }),
    listOrders(tx, { customerId, dealId }),
    loadTaxRules(tx),
  ]);
  const canonical = new Map(partners.map((p) => [p.id, p.mergedIntoId ?? p.id]));
  const partnerIds = partners
    .filter((p) => partnerId && canonical.get(p.id) === partnerId)
    .map((p) => p.id);
  const read = features.find((f) => f.billingDocuments)!.billingDocuments!;
  const documents = await read(tx, {
    partnerIds: dealId ? [] : partnerIds,
    invoiceIds,
    today: data.today,
  });
  const rows: CustomerBilling["rows"] = [];
  for (const row of documents.rows) {
    const shares =
      row.type === "invoice"
        ? (data.targets.get(row.id)?.split.shares ?? unassigned.shares)
        : unassigned.shares;
    const sameRecipient = canonical.get(row.partnerId) === partnerId;
    const parts = billingShares(
      row.total,
      row.balance,
      shares,
      owners,
      sameRecipient ? customerId : null,
    ).filter((s) => s.customerId === customerId && (!dealId || s.dealId === dealId));
    if (!parts.length) continue;
    rows.push({
      ...row,
      total: sum(parts.map((s) => s.total)),
      balance: sum(parts.map((s) => s.balance)),
      deals: parts.flatMap((s) => (s.dealId ? (titles.get(s.dealId) ?? []) : [])),
      showRecipient: !sameRecipient,
    });
  }
  const restricted = new Set(
    orders
      .filter((o) => o.lines.length)
      .flatMap((o) => o.documents.filter((doc) => doc.docType === "invoice").map((doc) => doc.id)),
  );
  const sales = new Map<string, bigint>();
  for (const target of data.targets.values()) {
    if (
      restricted.has(target.id) ||
      !target.split.shares.some((s) => s.dealId && titles.has(s.dealId))
    )
      continue;
    for (const entry of target.entries) {
      const { netSales } = entryAmounts(entry.fiscalYear, entry.lines);
      for (const part of allocate(netSales, target.split.shares)) {
        if (part.dealId) sales.set(part.dealId, (sales.get(part.dealId) ?? 0n) + part.amount);
      }
    }
  }
  const standardRate = resolveTaxRule("sales_10", data.today, rules)?.ratePercent ?? 0;
  const remaining = deals.flatMap((deal) => {
    const amount = unbilled({
      completed: !!deal.dealPlan?.completedOn && !deal.dealPlan.deletedAt,
      won: deal.stage.kind === "won",
      amount: deal.amount,
      exempt: data.exempt,
      standardRate,
      orders: orders
        .filter((o) => o.order.dealId === deal.id)
        .map((o) => ({ ...o.order, grossBalance: o.lines.length ? o.grossBalance : null })),
      netSales:
        (sales.get(deal.id) ?? 0n) +
        sum(deal.dealItems.filter((i) => i.kind === "sales").map((i) => i.amount)),
    });
    return amount === null ? [] : [amount];
  });
  const recurring = dealId
    ? []
    : documents.recurring.filter((row) => {
        const assigned = data.targets
          .get(row.id)
          ?.split.shares.find((s) => s.dealId && owners.has(s.dealId))?.dealId;
        return assigned ? titles.has(assigned) : canonical.get(row.partnerId) === partnerId;
      });
  const linked = new Map(
    partners.flatMap((p) =>
      p.customer && canReadBillingCustomer(p.customer) && p.customer.id !== customerId
        ? [[canonical.get(p.id)!, p.customer.name] as const]
        : [],
    ),
  );
  return {
    customer: { id: customer.id, name: customer.name, revision: customer.revision },
    today: data.today,
    partnerId,
    partners: partners
      .filter((p) => p.isActive && !p.mergedIntoId)
      .map((p) => ({
        id: p.id,
        name: p.name,
        isActive: !linked.has(p.id),
        linkedCustomer: linked.get(p.id),
      })),
    deals: deals
      .filter((d) => d.stage.kind !== "lost" && (!d.dealPlan?.completedOn || d.dealPlan.deletedAt))
      .map((d) => ({ id: d.id, title: d.title })),
    rows,
    recurring,
    totals: { ...billingTotals(rows), unbilled: remaining.length ? sum(remaining) : null },
  };
}

async function getBilling(db: Db, scope: Scope) {
  if (!(await billingEnabled(db))) return null;
  return snapshot(
    db,
    (data, tx) => readBilling(data, tx, scope),
    [],
    false,
    async (tx) => {
      if (!(await billingEnabled(tx))) return { stop: null };
      const customer = await tx.customer.findFirst({
        where: {
          deletedAt: null,
          ...("customerId" in scope
            ? { id: scope.customerId }
            : { deals: { some: { id: scope.dealId, deletedAt: null } } }),
        },
      });
      return customer && canReadBillingCustomer(customer) ? null : { stop: null };
    },
  );
}
export function getCustomerBilling(db: Db, customerId: string) {
  return getBilling(db, { customerId });
}
export function getDealBilling(db: Db, dealId: string) {
  return getBilling(db, { dealId });
}
export function getDealProfitWithBilling(db: Db, dealId: string) {
  return snapshot(db, async (data, tx) => {
    const result = await readDealProfit(data, tx, dealId);
    const billing =
      result && (await billingEnabled(tx)) ? await readBilling(data, tx, { dealId }) : null;
    return { result, billing };
  });
}
