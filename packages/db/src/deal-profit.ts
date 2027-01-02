// Requires features: deal-profit
import {
  accrualReversalSourceId,
  parseYearEndSourceId,
  dateParts,
  lastDayOfMonth,
  isCalendarDate,
  DEAL_PROFIT_EXCLUDED_CODES,
} from "@niho-finance/ledger";
import { z } from "zod";
import { orderRecords, orderedQuotes } from "./order-documents";
import { features } from "./features";
import type { DealLabour } from "./features/types";
import { optionalDate, optionalText } from "./schema-fields";
import type { Db } from "./audit";
import { fromDbDate, todayInJapan, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { normalizeCustomerText } from "./customer-schemas";
import { userDisplayName } from "./users";
import {
  allocate,
  documentSplits,
  entryAmounts,
  journalGroups,
  profitNumbers,
  purchaseBalance,
  splitAmount,
  sum,
  unassigned,
  type Split,
} from "./deal-profit-math";
import type { DealLink, Prisma } from "./prisma";

const active = { deletedAt: null, customer: { deletedAt: null } };
const party = { select: { id: true, name: true } } as const;
export async function billingEnabled(db: Db) {
  if (!features.some((f) => f.billingDocuments)) return false;
  const company = await db.company.findFirst({
    select: { invoicingEnabled: true, customersEnabled: true, dealProfitEnabled: true },
    orderBy: { createdAt: "asc" },
  });
  return !!(company?.invoicingEnabled && company.customersEnabled && company.dealProfitEnabled);
}
export const customerSelect = {
  select: {
    id: true,
    name: true,
    erasedAt: true,
    partner: {
      select: { id: true, isActive: true, mergedInto: { select: { id: true, isActive: true } } },
    },
  },
} as const;
type Customer = Prisma.CustomerGetPayload<typeof customerSelect>;
/** 顧客とつながっている、使える取引先。統合されていれば統合先。 */
export function customerPartnerId({ partner }: Customer) {
  const current = partner?.mergedInto ?? partner;
  return current?.isActive ? current.id : null;
}
const entrySelect = {
  id: true,
  entryDate: true,
  no: true,
  sourceKind: true,
  sourceId: true,
  reversalOfId: true,
  replacedById: true,
  status: true,
  description: true,
  fiscalYear: { select: { accountingMethod: true, consumptionTax: true } },
  lines: {
    select: {
      amount: true,
      taxAmount: true,
      side: true,
      account: { select: { kind: true, code: true } },
      partner: party,
    },
  },
} as const;
type Entry = Prisma.JournalEntryGetPayload<{ select: typeof entrySelect }>;
const invoiceSelect = {
  advance: true,
  id: true,
  docType: true,
  title: true,
  issueDate: true,
  revenueDate: true,
  dueDate: true,
  number: true,
  total: true,
  taxByRate: true,
  status: true,
  partner: party,
  sourceInvoiceId: true,
  dealOrder: { select: { id: true, title: true, dealId: true } },
  recurringInvoiceId: true,
  journalEntryId: true,
  issueApproval: { select: { status: true } },
  consolidationSources: {
    select: { sourceId: true, basisAmount: true },
    orderBy: { position: "asc" },
  },
} as const;
type Invoice = Prisma.InvoiceGetPayload<{ select: typeof invoiceSelect }>;
const recurringSelect = {
  id: true,
  name: true,
  partner: party,
  startDate: true,
  isActive: true,
} as const;

export function invoiceNet(invoice: Pick<Invoice, "total" | "taxByRate">) {
  const taxes = invoice.taxByRate;
  const tax =
    taxes && typeof taxes === "object" && !Array.isArray(taxes)
      ? sum(
          Object.values(taxes).map((t) => {
            if (typeof t !== "number" && typeof t !== "string")
              throw new SettingsError("書類の消費税を確認してください");
            return BigInt(t);
          }),
        )
      : 0n;
  return invoice.total - tax;
}

function groupBy<T>(rows: T[], key: (row: T) => string) {
  const result = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = result.get(k) ?? [];
    list.push(row);
    result.set(k, list);
  }
  return result;
}

// 仕訳のつながりだけを先に広げ、金額と行は最後に一度だけ読む。
async function readJournals(db: Db, seeds: string[]) {
  const ids = new Set(seeds);
  const connections: string[][] = [];
  let frontier = [...ids];
  while (frontier.length) {
    const next = new Set<string>();
    const add = (id: string | null | undefined) => {
      if (id && !ids.has(id)) {
        ids.add(id);
        next.add(id);
      }
    };
    const [nodes, schedules, links] = await Promise.all([
      db.journalEntry.findMany({
        where: { id: { in: frontier }, sourceKind: { not: "payroll" } },
        select: {
          id: true,
          reversalOfId: true,
          replacedById: true,
          sourceKind: true,
          sourceId: true,
        },
      }),
      // 毎月の計上からも元の予定へ戻る。年度末の振替は複数の予定を 1 本にまとめるので、つながりに使わない。
      db.expenseSchedule.findMany({
        where: {
          OR: [
            { paymentLine: { journalEntryId: { in: frontier } } },
            { originalLine: { journalEntryId: { in: frontier } } },
            { postings: { some: { journalEntryId: { in: frontier }, kind: { not: "transfer" } } } },
          ],
        },
        select: {
          paymentLine: { select: { journalEntryId: true } },
          originalLine: { select: { journalEntryId: true } },
          postings: { where: { kind: { not: "transfer" } }, select: { journalEntryId: true } },
        },
      }),
      db.documentLink.findMany({
        where: { journalEntryId: { in: frontier } },
        select: { documentId: true },
      }),
    ]);
    const wallets: string[] = [];
    for (const node of nodes) {
      add(node.reversalOfId);
      add(node.replacedById);
      if (node.sourceKind === "wallet_txn" && node.sourceId) wallets.push(node.sourceId);
      const source = parseYearEndSourceId(node.sourceId);
      if (source?.purpose === "accrual_reversal") add(source.originalEntryId);
    }
    const documentIds = [...new Set(links.map((l) => l.documentId))];
    const [related, documents, registrations] = await Promise.all([
      db.journalEntry.findMany({
        where: {
          sourceKind: { not: "payroll" },
          OR: [
            { reversalOfId: { in: frontier } },
            { replacedById: { in: frontier } },
            { sourceKind: "wallet_txn", sourceId: { in: wallets } },
            { sourceId: { in: frontier.map(accrualReversalSourceId) } },
          ],
        },
        select: { id: true },
      }),
      db.document.findMany({
        where: { id: { in: documentIds } },
        select: { id: true, payableEntryId: true },
      }),
      db.auditLog.findMany({
        where: { entity: "payable", entityId: { in: documentIds }, action: "payable.register" },
        select: { entityId: true, after: true },
      }),
    ]);
    for (const r of related) add(r.id);
    for (const { paymentLine, originalLine, postings } of schedules) {
      const group = [paymentLine, ...(originalLine ? [originalLine] : []), ...postings].map(
        (l) => l.journalEntryId,
      );
      group.forEach(add);
      connections.push(group);
    }
    // payable.register の entityId は書類 ID、after.entryId は計上 ID。証憑の添付先は使わない。
    const payable = documents.flatMap((d) =>
      d.payableEntryId ? [{ id: d.id, entry: d.payableEntryId }] : [],
    );
    for (const { entityId, after } of registrations) {
      if (
        entityId &&
        after &&
        typeof after === "object" &&
        !Array.isArray(after) &&
        typeof after.entryId === "string"
      )
        payable.push({ id: entityId, entry: after.entryId });
    }
    for (const list of groupBy(payable, (p) => p.id).values()) {
      const group = list.map((p) => p.entry);
      group.forEach(add);
      connections.push(group);
    }
    frontier = [...next];
  }
  const entries = await db.journalEntry.findMany({
    where: { id: { in: [...ids] }, sourceKind: { not: "payroll" } },
    select: entrySelect,
  });
  return { entries, connections };
}

export async function readProfitSources(
  db: Db,
  today = todayInJapan(),
  extra: string[] = [],
  documentsOnly = false,
) {
  const day = toDbDate(today);
  const [deals, links, invoices, recurring, periods, trades] = await Promise.all([
    db.deal.findMany({
      where: active,
      include: {
        customer: customerSelect,
        stage: { select: { name: true, kind: true, inOutlook: true, isActive: true } },
        assignee: { select: { id: true, name: true, email: true } },
        dealOrders: { where: { deletedAt: null }, orderBy: { orderedOn: "desc" } },
        dealItems: { where: { deletedAt: null }, orderBy: { occurredOn: "desc" } },
        dealPlan: true,
      },
    }),
    db.dealLink.findMany({
      where: { deletedAt: null, deal: active },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    db.invoice.findMany({
      select: invoiceSelect,
      orderBy: { issueDate: "desc" },
    }),
    db.recurringInvoice.findMany({ select: recurringSelect, orderBy: { startDate: "desc" } }),
    db.fiscalYear.findMany({
      select: { startDate: true, endDate: true, consumptionTax: true, accountingMethod: true },
    }),
    documentsOnly
      ? []
      : db.manualOpenTrade.findMany({
          where: { purchaseOrderId: { not: null } },
          select: {
            journalEntryId: true,
            cancelEntryId: true,
            purchaseOrderId: true,
            amount: true,
            voidedAt: true,
          },
        }),
  ]);
  const periodOn = (date: Date) => periods.find((y) => y.startDate <= date && date <= y.endDate);
  const period = periodOn(day);
  const exempt = period?.consumptionTax === "exempt";
  const docs = invoices.map((i) => ({
    ...i,
    net: invoiceNet(i),
    exempt: (periodOn(i.revenueDate ?? i.issueDate) ?? period)?.consumptionTax === "exempt",
  }));
  const byInvoice = new Map(docs.map((i) => [i.id, i]));
  const directMarks = groupBy(
    links.filter((l) => !l.journalEntryId),
    (l) => l.invoiceId ?? l.recurringInvoiceId!,
  );
  const splits = documentSplits(docs, directMarks, (d) => byInvoice.get(d.id)!.exempt);
  const seeds = documentsOnly
    ? []
    : [
        ...extra,
        ...links.map((l) => l.journalEntryId),
        ...docs
          .filter((i) => splits.get(i.id)?.shares.some((s) => s.dealId !== null))
          .map((i) => i.journalEntryId),
        ...trades.flatMap((t) => [t.journalEntryId, t.cancelEntryId]),
      ].filter((id): id is string => !!id);
  const { entries, connections } = await readJournals(db, seeds);
  const groups = journalGroups(entries, [
    ...connections,
    ...trades.map((t) => [t.journalEntryId, t.cancelEntryId].filter((id): id is string => !!id)),
  ]);
  const root = (id: string) => groups.get(id)?.[0]?.id ?? id;
  const marks = groupBy(links, (l) =>
    l.journalEntryId ? root(l.journalEntryId) : (l.invoiceId ?? l.recurringInvoiceId!),
  );
  const purchaseTrades = groupBy(
    trades.filter((t) => t.journalEntryId),
    (t) => root(t.journalEntryId!),
  );
  const byEntry = new Map(entries.map((e) => [e.id, e]));

  const reversals = new Map(entries.map((e) => [e.reversalOfId, e]));
  const targets = new Map<string, ProfitTarget>();
  const via = new Map<string, string>();
  const receivedBills = new Set<string>();
  for (const i of docs) {
    const purchase = i.docType === "purchase_order";
    if (i.docType !== "invoice" && i.docType !== "quote" && !purchase && i.docType !== "delivery")
      continue;
    const entry = i.journalEntryId ? byEntry.get(i.journalEntryId) : undefined;
    const related =
      entry &&
      i.docType === "invoice" &&
      i.status !== "draft" &&
      i.issueApproval?.status !== "pending"
        ? [entry, reversals.get(entry.id)].filter((e): e is Entry => !!e)
        : [];
    // 下書きの番号は仮の値なので出さない。
    const number = i.status === "draft" ? "" : i.number;
    const title = i.title || number || docLabels[i.docType];
    targets.set(i.id, {
      id: i.id,
      kind: "invoice",
      purchase,
      party: i.partner,
      title,
      date: fromDbDate(i.issueDate),
      status: i.issueApproval?.status === "pending" ? "承認待ち" : statusLabels[i.status],
      label: i.advance ? "請求書（前受金）" : docLabels[i.docType],
      basis: i.exempt ? i.total : i.net,
      exempt: i.exempt,
      entries: related,
      split: splits.get(i.id)!,
      marks: marks.get(i.id) ?? [],
      candidate: i.status !== "void" && i.docType !== "delivery",
      listed:
        !i.advance &&
        (purchase ? i.status === "sent" : i.status !== "void" && i.docType !== "delivery"),
      quote: i.docType === "quote" && (i.status === "issued" || i.status === "sent"),
      tax: i.total - i.net,
      number,
      remaining: 0n,
    });
  }
  for (const r of recurring) {
    const links = marks.get(r.id) ?? [];
    targets.set(r.id, {
      id: r.id,
      kind: "recurring",
      purchase: false,
      party: r.partner,
      title: r.name,
      date: fromDbDate(r.startDate),
      status: r.isActive ? "有効" : "停止中",
      label: "定期請求",
      basis: 0n,
      entries: [],
      split: splitAmount(links, 0n),
      marks: links,
      candidate: true,
      listed: r.isActive,
      quote: false,
      tax: 0n,
      number: "",
      remaining: 0n,
    });
  }
  const paid = new Map<string, bigint>();
  const attached = new Map<string, bigint>();
  for (const trade of trades) {
    if (
      !trade.voidedAt &&
      !trade.cancelEntryId &&
      trade.purchaseOrderId &&
      trade.journalEntryId &&
      byEntry.get(trade.journalEntryId)?.status === "posted"
    )
      paid.set(trade.purchaseOrderId, (paid.get(trade.purchaseOrderId) ?? 0n) + trade.amount);
  }
  for (const group of new Set(groups.values())) {
    const first = group[0]!;
    const trade = purchaseTrades.get(first.id)?.[0];
    const direct = marks.get(first.id) ?? [];
    const purchase = trade?.purchaseOrderId;
    const invoiceId = extra.length
      ? (purchase ??
        group.find((e) => e.sourceKind === "invoice" && e.sourceId)?.sourceId ??
        docs.find((i) => i.journalEntryId && root(i.journalEntryId) === first.id)?.id)
      : undefined;
    if (invoiceId) via.set(first.id, invoiceId);
    const { target, gross } = journalTarget(
      group,
      direct,
      purchase ? (splits.get(purchase) ?? unassigned) : null,
    );
    const received = groupBy(
      direct.filter((m) => m.purchaseOrderId),
      (m) => m.purchaseOrderId!,
    );
    for (const [order, list] of received) {
      const share = list.some((m) => m.amount === null)
        ? gross
        : (sum(list.map((m) => m.amount!)) * gross) / list[0]!.basisAmount!;
      attached.set(order, (attached.get(order) ?? 0n) + share);
    }
    if (target.blocked === "請求書に案件を付けてください")
      targets.set(first.id, { ...target, split: unassigned, entries: [] });
    else if (target.candidate || direct.length || trade) targets.set(first.id, target);
  }
  for (const i of docs) {
    if (i.docType !== "purchase_order" || i.status !== "sent") continue;
    const target = targets.get(i.id)!;
    target.remaining = purchaseBalance(
      i.total,
      i.net,
      paid.get(i.id) ?? 0n,
      attached.get(i.id) ?? 0n,
      exempt,
    );
    const gross = i.total - (paid.get(i.id) ?? 0n) - (attached.get(i.id) ?? 0n);
    target.remainingGross = gross > 0n ? gross : 0n;
  }
  if (extra.length) {
    const ids = extra.flatMap((id) => groups.get(id)?.map((e) => e.id) ?? []);
    const documents = await db.document.findMany({
      where: { kind: "invoice_in", payableEntryId: { in: ids } },
      select: { payableEntryId: true },
    });
    for (const d of documents) if (d.payableEntryId) receivedBills.add(root(d.payableEntryId));
  }
  return {
    today,
    via,
    receivedBills,
    deals,
    entries,
    targets,
    root,
    byInvoice,
    exempt,
    inclusive: period?.accountingMethod === "tax_inclusive" && !exempt,
  };
}

function journalTarget(group: Entry[], direct: DealLink[], purchase: Split | null) {
  const first = group[0]!;
  const amounts = group.map((e) => entryAmounts(e.fiscalYear, e.lines));
  const hasSales = amounts.some((a) => a.hasSales),
    hasCost = amounts.some((a) => a.hasCost);
  const invoice = group.some((e) => e.sourceKind === "invoice");

  const basis = sum(amounts.map((a) => (hasSales ? a.sales : a.cost)));
  const gross = sum(amounts.map((a) => a.grossCost));
  const latest =
    [...group].reverse().find((e) => e.status === "posted" && !e.reversalOfId) ?? first;

  const split = purchase ?? splitAmount(direct, basis);
  const cancelled = group.every((e) => e.status === "voided" || !!e.reversalOfId) && basis === 0n;
  const blocked = invoice
    ? "請求書に案件を付けてください"
    : purchase
      ? "発注書に案件を付けてください"
      : null;
  const target: ProfitTarget = {
    id: first.id,
    kind: "journal",
    purchase: hasCost && !hasSales,
    party: latest.lines.find((l) => l.partner)?.partner ?? null,
    title: latest.description,
    date: fromDbDate(latest.entryDate),
    status: cancelled ? "取消済み" : "",
    label: "取引",
    basis,
    exempt: latest.fiscalYear.consumptionTax === "exempt",
    entries: group,
    split,
    marks: direct,
    candidate: !blocked && !cancelled && (hasCost || hasSales),
    listed: false,
    quote: false,
    tax: 0n,
    number: String(latest.no),
    remaining: 0n,
    blocked,
    mixed: hasSales && hasCost,
  };
  return { target, gross, latest };
}

const statusLabels = {
  draft: "下書き",
  issued: "発行済み",
  sent: "送付済み",
  paid: "入金済み",
  void: "無効",
};
const docLabels = {
  payment_notice: "支払通知書",
  invoice: "請求書",
  quote: "見積書",
  purchase_order: "発注書",
  delivery: "納品書",
};
export type ProfitTarget = {
  id: string;
  kind: "invoice" | "journal" | "recurring";
  purchase: boolean;
  party: { id: string; name: string } | null;
  title: string;
  date: string;
  status: string;
  label: string;
  basis: bigint;
  exempt?: boolean;
  entries: Entry[];
  split: Split;
  marks: DealLink[];
  /** 案件を付けられる。 */
  candidate: boolean;
  /** 「請求書を付ける」「原価を付ける」の候補に出す書類。 */
  listed: boolean;
  quote: boolean;
  tax: bigint;
  number: string;
  remaining: bigint;
  remainingGross?: bigint;
  blocked?: string | null;
  mixed?: boolean;
};

function targetView(target: ProfitTarget, detailId: string | undefined, exempt: boolean) {
  const link = target.marks.find((l) => l.dealId === detailId);
  return {
    id: target.id,
    kind: target.kind,
    label: target.label,
    title: target.title,
    party: target.party,
    date: target.date,
    status: target.status,
    number: target.number,
    purchase: target.purchase,
    mixed: target.mixed ?? false,
    basis: target.basis,
    tax: target.tax,
    exempt: target.exempt ?? exempt,
    needsReview: !!link && target.split.needsReview,
    linkId: link?.id,
    amount: link?.amount,
    purchaseOrderId: link?.purchaseOrderId,
    sales: 0n,
    cost: 0n,
    remaining: 0n,
  };
}
type Filter = {
  show?: string;
  userId?: string;
  status?: string;
  assigneeId?: string;
  q?: string;
  from?: string;
  to?: string;
};
export function calculateProfit(
  data: Awaited<ReturnType<typeof readProfitSources>>,
  filter: Filter = {},
  detailId?: string,
  labour?: DealLabour | null,
) {
  const { deals, targets, exempt, inclusive } = data;
  const start = filter.from ? filter.from + "-01" : null;
  const endMonth = filter.to ? filter.to + "-01" : null;
  const parts = endMonth && isCalendarDate(endMonth) ? dateParts(endMonth) : null;
  const end = parts ? lastDayOfMonth(parts.year, parts.month) : null;
  const within = (date: string) => (!start || date >= start) && (!end || date <= end);
  const totals = new Map<
    string | null,
    { sales: bigint; netSales: bigint; cost: bigint; purchase: bigint }
  >();
  function get(id: string | null) {
    const value = totals.get(id) ?? { sales: 0n, netSales: 0n, cost: 0n, purchase: 0n };
    totals.set(id, value);
    return value;
  }
  const rows = [];
  const quotes = [];
  let quoteCount = 0;
  for (const target of targets.values()) {
    const { entries, split } = target;
    const weights = split.shares;
    const mine = weights.some((s) => s.dealId === detailId);

    if (!detailId && weights.every((s) => s.dealId === null)) continue;
    const view = targetView(target, detailId, exempt);
    if (detailId && target.quote && (quoteCount++ < 50 || mine || view.linkId)) quotes.push(view);
    for (const e of entries) {
      const amounts = entryAmounts(e.fiscalYear, e.lines);
      for (const key of ["sales", "cost", "netSales"] as const) {
        for (const part of allocate(amounts[key], weights)) {
          if (key === "netSales" || within(fromDbDate(e.entryDate)))
            get(part.dealId)[key] += part.amount;
          if (detailId && part.dealId === detailId && key !== "netSales") view[key] += part.amount;
        }
      }
    }
    for (const part of allocate(target.remaining, weights)) {
      get(part.dealId).purchase += part.amount;
      if (detailId && part.dealId === detailId) view.remaining += part.amount;
    }
    if (mine || view.linkId) rows.push(view);
  }
  const results = deals.map((d) => {
    const plan = d.dealPlan?.deletedAt ? null : d.dealPlan;
    const total = get(d.id);
    for (const item of d.dealItems) {
      if (item.kind === "sales") {
        total.netSales += item.amount;
        if (within(fromDbDate(item.occurredOn))) total.sales += item.amount;
      } else if (within(fromDbDate(item.occurredOn))) total.cost += item.amount;
    }
    const won = d.stage.kind === "won";
    const ordered = won || !!d.dealOrders.length;
    const completed = !!plan?.completedOn;
    const hours = labour?.plans.find((p) => p.dealId === d.id);
    const months = labour?.months.filter((m) => m.dealId === d.id && within(m.month + "-01")) ?? [];
    const labourCost = sum(months.map((m) => m.cost ?? 0n));
    const numbers = profitNumbers({
      labour: labourCost,
      plannedLabour: hours && hours.plannedMinutes !== null ? hours.plannedCost : null,
      ...total,
      orders: d.dealOrders,
      won,
      amount: d.amount,
      plannedCost: plan?.plannedCost ?? null,
      completed,
      exempt,
    });
    return {
      id: d.id,
      title: d.title,
      customer: { id: d.customer.id, name: d.customer.name, erased: !!d.customer.erasedAt },
      stage: d.stage.name,
      stageId: d.stageId,
      stageKind: d.stage.kind,
      revision: d.revision,
      amount: d.amount,
      expectedOn: d.expectedOn ? fromDbDate(d.expectedOn) : null,
      memo: d.memo,
      assigneeId: d.assigneeId,
      assignee: d.assignee ? userDisplayName(d.assignee) : "—",
      ordered,
      completed,
      completedOn: plan?.completedOn ? fromDbDate(plan.completedOn) : null,
      plannedCost: plan?.plannedCost ?? null,
      planRevision: plan?.revision ?? 0,
      due: plan?.dueOn ? fromDbDate(plan.dueOn) : null,
      closedOn: d.closedOn ? fromDbDate(d.closedOn) : null,
      ...numbers,
      ...(labour && {
        labour: {
          minutes: months.reduce((n, m) => n + m.minutes, 0),
          cost: labourCost,
          missing:
            months.some((m) => m.cost === null) ||
            (!start &&
              !end &&
              !completed &&
              !!hours?.plannedMinutes &&
              labour.currentRate === null),
          plannedMinutes: hours?.plannedMinutes ?? null,
          revision: hours?.revision ?? 0,
          isOpen: hours?.isOpen ?? null,
        },
      }),
    };
  });
  const query = normalizeCustomerText(filter.q ?? "");
  const filtered = results.filter(
    (d) =>
      (!detailId || d.id === detailId) &&
      (filter.show === "mine" || !filter.assigneeId || d.assigneeId === filter.assigneeId) &&
      (!query || normalizeCustomerText(d.title + d.customer.name).includes(query)),
  );
  const groups = {
    active: filtered.filter((d) => d.ordered && !d.completed),
    before: filtered.filter(
      (d) => !d.ordered && (d.stageKind === "open" || d.stageKind === "hold"),
    ),
    completed: filtered.filter((d) => d.completed),
    mine: filtered.filter(
      (d) => d.assigneeId === filter.userId && !d.completed && d.stageKind !== "lost",
    ),
    all: filtered,
  };
  const show = filter.show ?? filter.status;
  const dealsInView = (
    detailId
      ? filtered
      : show === "before" || show === "mine" || show === "completed" || show === "all"
        ? groups[show]
        : groups.active
  ).sort(
    (a, b) => (a.due ?? "~").localeCompare(b.due ?? "~") || a.title.localeCompare(b.title, "ja"),
  );
  return {
    deals: dealsInView,
    counts: {
      active: groups.active.length,
      before: groups.before.length,
      completed: groups.completed.length,
      mine: groups.mine.length,
      all: groups.all.length,
    },
    rows: rows.sort((a, b) => b.date.localeCompare(a.date)),
    quotes,
    exempt,
    inclusive,
  };
}

export async function snapshot<T>(
  db: Db,
  read: (data: Awaited<ReturnType<typeof readProfitSources>>, tx: Db) => T | Promise<T>,
  extra: string[] = [],
  documentsOnly = false,
) {
  async function load(tx: Db) {
    const company = await tx.company.findFirst({
      select: { customersEnabled: true, dealProfitEnabled: true },
      orderBy: { createdAt: "asc" },
    });
    if (!company?.customersEnabled || !company.dealProfitEnabled)
      throw new SettingsError("受注・粗利をオンにしてください");
    return read(await readProfitSources(tx, undefined, extra, documentsOnly), tx);
  }
  return "$transaction" in db
    ? db.$transaction(load, { isolationLevel: "RepeatableRead", timeout: 30_000 })
    : load(db);
}

export function listDealProfit(db: Db, filter: Filter = {}) {
  return snapshot(db, async (data, tx) =>
    calculateProfit(
      data,
      filter,
      undefined,
      await features.find((f) => f.dealLabour)?.dealLabour?.(tx),
    ),
  );
}

export function getDealProfit(db: Db, id: string) {
  return snapshot(db, (data, tx) => readDealProfit(data, tx, id));
}
export async function readDealProfit(
  data: Awaited<ReturnType<typeof readProfitSources>>,
  tx: Db,
  id: string,
) {
  const deal = data.deals.find((d) => d.id === id);
  if (!deal) return null;
  const labour = await features.find((f) => f.dealLabour)?.dealLabour?.(tx);
  const result = calculateProfit(data, {}, id, labour);
  const nextTask = await tx.customerTask.findFirst({
    where: {
      customerId: deal.customerId,
      deletedAt: null,
      doneAt: null,
      OR: [{ dealId: id }, { dealId: null }],
    },
    orderBy: [{ dueOn: "asc" }, { id: "asc" }],
    select: { dueOn: true, content: true },
  });
  const others = data.deals
    .filter((d) => d.id !== id && !d.customer.erasedAt)
    .map(({ id, title, customer }) => ({ id, title, customer: customer.name }));
  const records = await orderRecords(
    tx,
    deal.dealOrders.map((o) => o.id),
  );
  const orders = result.quotes.length ? await orderedQuotes(tx, false) : new Map<string, string>();
  return {
    ...result,
    quotes: result.quotes.filter((q) => !orders.has(q.id)),
    rows: result.rows.map((row) => {
      const invoice = data.byInvoice.get(row.id);
      const sources = invoice
        ? [
            invoice.sourceInvoiceId,
            ...invoice.consolidationSources.map((source) => source.sourceId),
            invoice.recurringInvoiceId,
          ]
        : [data.via.get(row.id)];
      return {
        ...row,
        allocated:
          allocate(row.basis, data.targets.get(row.id)!.split.shares).find((s) => s.dealId === id)
            ?.amount ?? row.basis,
        inheritedFrom:
          row.linkId && (row.amount === null || row.amount === row.basis)
            ? []
            : sources.filter(
                (source): source is string =>
                  !!source &&
                  data.targets.get(source)?.split.shares.some((s) => s.dealId === id) === true,
              ),
      };
    }),
    labourMonths: labour?.months.filter((m) => m.dealId === id) ?? [],
    others,
    partnerId: customerPartnerId(deal.customer),
    deal: result.deals[0]!,
    nextTask: nextTask && { ...nextTask, dueOn: fromDbDate(nextTask.dueOn) },
    orders: deal.dealOrders.map((o) => ({
      ...o,
      progress: records.find((r) => r.order.id === o.id)?.progress,
      quote: o.quoteId ? data.byInvoice.get(o.quoteId)?.number : null,
      revised: !!o.quoteId && data.byInvoice.get(o.quoteId)?.status === "void",
    })),
    items: deal.dealItems,
    plan: deal.dealPlan?.deletedAt ? null : deal.dealPlan,
  };
}
export type DealProfitDetail = NonNullable<Awaited<ReturnType<typeof getDealProfit>>>;
export type DealProfitList = Awaited<ReturnType<typeof listDealProfit>>;

/** 外注費・業務委託費: 標準の科目では販売費だが、案件に最も関わる（31 §2.5）。 */
const OUTSOURCING_CODES = ["5100", "5110"];
const searchSchema = z.object({
  side: z.enum(["sales", "cost"]),
  from: optionalDate("開始日"),
  to: optionalDate("終了日"),
  q: optionalText("検索", 100),
  replacement: z.boolean().optional(),
  includeOther: z.boolean().optional(),
  cursor: z
    .object({
      date: z.string().refine(isCalendarDate),
      id: z.string().min(1).max(64),
      kind: z.enum(["invoice", "journal", "recurring"]),
    })
    .optional(),
});
export function searchDealTargets(
  db: Db,
  dealId: string | undefined,
  filter: {
    side: "sales" | "cost";
    from?: string;
    to?: string;
    q?: string;
    replacement?: boolean;
    includeOther?: boolean;
    cursor?: Pick<ProfitTarget, "id" | "kind" | "date">;
  },
) {
  const { side, from, to, q, replacement, includeOther, cursor } = searchSchema.parse(filter);
  const unlinked = dealId === undefined;
  const end = unlinked && cursor && (!to || cursor.date < to) ? cursor.date : to;
  type Key = Pick<ProfitTarget, "id" | "kind" | "date">;
  function compare(a: Key, b: Key) {
    return b.date.localeCompare(a.date) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id);
  }
  return snapshot(db, async (data, tx) => {
    if (!unlinked && !data.deals.some((d) => d.id === dealId))
      throw new SettingsError("案件が見つかりません");
    const cost = side === "cost";
    const rows: ReturnType<typeof targetView>[] = [];
    function collect(t: ProfitTarget) {
      const row = targetView(t, dealId, data.exempt);
      if (unlinked && cursor && compare(row, cursor) <= 0) return false;
      rows.push(row);
      return true;
    }
    const word = q?.normalize("NFKC").toLowerCase();
    if (!replacement)
      for (const t of data.targets.values()) {
        if (!t.listed || t.purchase !== cost || t.split.shares.some((s) => s.dealId !== null))
          continue;
        if ((from && t.date < from) || (end && t.date > end)) continue;
        if (unlinked && t.marks.length) continue;
        if (
          word &&
          ![t.title, t.number, t.party?.name].some((v) =>
            v?.normalize("NFKC").toLowerCase().includes(word),
          )
        )
          continue;
        collect(t);
      }
    const excluded = new Set(
      [...data.targets.values()]
        .filter((t) => t.kind === "journal" && (t.marks.length > 0 || t.blocked))
        .flatMap((t) => t.entries.map((e) => e.id)),
    );
    const where: Prisma.JournalEntryWhereInput = {
      status: "posted",
      reversalOfId: null,
      sourceKind: { notIn: ["payroll", "invoice"] },
      NOT: { manualOpenTrade: { is: { purchaseOrderId: { not: null } } } },
      entryDate: { ...(from && { gte: toDbDate(from) }), ...(end && { lte: toDbDate(end) }) },
      lines: {
        some: {
          account: cost
            ? {
                kind: "expense",
                code: { notIn: [...DEAL_PROFIT_EXCLUDED_CODES] },
                ...(unlinked &&
                  !includeOther && {
                    OR: [{ group: "cost_of_sales" as const }, { code: { in: OUTSOURCING_CODES } }],
                  }),
              }
            : { kind: "revenue" },
        },
      },
      ...(q && {
        OR: [
          { description: { contains: q, mode: "insensitive" } },
          {
            lines: {
              some: {
                OR: [
                  { description: { contains: q, mode: "insensitive" } },
                  { partner: { name: { contains: q, mode: "insensitive" } } },
                ],
              },
            },
          },
          ...(/^\d+$/.test(q) && Number(q) <= 2147483647 ? [{ no: Number(q) }] : []),
        ],
      }),
    };
    let count = 0;
    // 同日の取引は仕訳番号順で読むため、続きの境目の日は最後まで集めてから書類と並べる。
    let boundary: Date | undefined;
    while (count < 51 || (unlinked && boundary)) {
      const limit = boundary ? 50 : 51 - count;
      const found = await tx.journalEntry.findMany({
        where: {
          ...where,
          ...(boundary && { entryDate: boundary }),
          id: { notIn: [...excluded] },
        },
        orderBy: [{ entryDate: "desc" }, { no: "desc" }, { id: "asc" }],
        take: limit,
        select: { id: true },
      });
      if (!found.length) break;
      const { entries, connections } = await readJournals(
        tx,
        found.map((e) => e.id),
      );
      for (const e of entries) excluded.add(e.id);
      const groups = journalGroups(entries, connections);
      for (const group of new Set(found.map((e) => groups.get(e.id)!))) {
        const { target, latest } = journalTarget(group, [], null);
        if (!target.candidate || target.purchase !== cost) continue;
        if (unlinked) {
          if (!found.some((e) => e.id === latest.id)) {
            excluded.delete(latest.id);
            continue;
          }
          target.id = latest.id;
        }
        if (collect(target)) {
          count++;
          if (unlinked && count === 51) boundary = latest.entryDate;
        }
      }
      if (found.length < limit) break;
    }
    rows.sort(unlinked ? compare : (a, b) => b.date.localeCompare(a.date));
    const page = rows.slice(0, 50);
    const received =
      unlinked && cost
        ? await tx.document.findMany({
            where: {
              kind: "invoice_in",
              payableEntryId: { in: page.filter((r) => r.kind === "journal").map((r) => r.id) },
            },
            select: { payableEntryId: true },
          })
        : [];
    return {
      rows: page.map((row) => ({
        ...row,
        receivedBill: received.some((d) => d.payableEntryId === row.id),
      })),
      more: rows.length > 50,
    };
  });
}
