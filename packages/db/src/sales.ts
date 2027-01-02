import type { SalesQueue } from "./invoice-types";
export type { SalesQueue } from "./invoice-types";
import { needsInvoiceCardLink } from "./invoice-card-links";
import { tradeOrigin } from "./trade-origin";
import { loadBillingCapacity } from "./invoice-billing";
import {
  isDraftInvoiceNumber,
  isSupplierDocument,
  type CalendarDate,
  type InvoiceDocType,
  type InvoiceStatus,
} from "@niho-finance/ledger";
import type { Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import {
  advanceStates,
  orderHook,
  balanceOf,
  invoicesWhere,
  readRecipientSnapshot,
  readLines,
} from "./invoices";
import { listManualOpenTrades } from "./manual-trades";
import type { InvoiceMailAttemptStatus, Prisma } from "./prisma";
import type { InvoiceStatusFilter } from "./schemas/invoicing";

export type SalesType = "advance" | InvoiceDocType | "receipt" | "all";

interface SalesFilters {
  books?: boolean;
  queue: SalesQueue;
  type: SalesType;
  from?: CalendarDate;
  to?: CalendarDate;
  q?: string | null;
  partner?: string | null;
  legacyStatus?: InvoiceStatusFilter;
  page: number;
  today: CalendarDate;
}

interface SalesRowFields {
  advance?: boolean;
  advanceState?: { received: bigint; used: bigint; remaining: bigint };
  id: string;
  number: string | null;
  partnerName: string;
  partnerId?: string;
  title: string | null;
  issueDate: CalendarDate;
  dueDate: CalendarDate | null;
  amount: bigint;
  total?: bigint;
  queue: Exclude<SalesQueue, "all"> | null;
  status: InvoiceStatus;
  sentAt: Date | null;
  mailScheduled?: boolean;
  missingCardLink?: boolean;
  approvalPending?: boolean;
}

export type SalesRow = SalesRowFields &
  (
    | {
        type: InvoiceDocType;
        converted: boolean;
        invoiced: boolean;
        orderedQuote?: boolean;
        pricesIncludeTax: boolean;
        mailAttemptStatus: InvoiceMailAttemptStatus | null;
      }
    | {
        type: "receipt";
        invoiceId: string | null;
        invoiceNumber: string | null;
        mailAttemptStatus: InvoiceMailAttemptStatus | null;
      }
    | { type: "manual" }
  );

const saleSelect = {
  advance: true,
  dealOrderId: true,
  lines: true,
  paymentMethods: true,
  cardLink: { select: { url: true, skippedAt: true } },
  sourceInvoiceId: true,
  id: true,
  docType: true,
  status: true,
  number: true,
  partner: { select: { name: true } },
  partnerId: true,
  issueApproval: { select: { status: true } },
  recipientSnapshot: true,
  title: true,
  issueDate: true,
  dueDate: true,
  total: true,
  pricesIncludeTax: true,
  subtotalByRate: true,
  consolidatedInto: {
    where: { invoice: { status: { not: "void" } } },
    take: 1,
    select: { invoiceId: true },
  },
  payments: true,
  sentAt: true,
  mailSchedules: {
    where: { status: { in: ["pending", "processing"] } },
    take: 1,
    select: { id: true },
  },
  mailAttemptStatus: true,
  journalEntry: { select: { status: true, entryDate: true } },
  convertedTo: {
    where: { status: { not: "void" }, docType: { in: ["invoice", "delivery"] } },
    select: { docType: true },
  },
} satisfies Prisma.InvoiceSelect;

type SaleInvoice = Prisma.InvoiceGetPayload<{ select: typeof saleSelect }>;

function hasInvoice(row: SaleInvoice): boolean {
  return (
    row.consolidatedInto.length > 0 || row.convertedTo.some(({ docType }) => docType === "invoice")
  );
}

function invoiceQueue(
  row: SaleInvoice,
  balance: bigint | null,
  dueDate: CalendarDate | null,
  today: CalendarDate,
  fullyBilled: boolean,
): SalesRow["queue"] {
  if (row.status === "draft") return "draft";
  if (row.status === "void") return null;
  if (row.docType === "quote" && (row.convertedTo.length || hasInvoice(row))) return "ordered";
  if (row.docType === "delivery" && fullyBilled) return "billed";
  if (row.docType !== "invoice" && row.status === "issued" && !row.sentAt) return "unsent";
  if (row.docType === "quote") return "awaiting-reply";
  if (row.docType === "delivery") return "awaiting-invoice";
  if (isSupplierDocument(row.docType)) return row.sentAt ? "sent" : null;
  if (!row.advance && row.journalEntry?.status !== "posted") return null;
  if (row.status === "paid" && balance === 0n) return "paid";
  if ((row.status !== "issued" && row.status !== "sent") || balance === null || balance <= 0n)
    return null;
  return dueDate && dueDate < today ? "overdue" : "receivable";
}

/** All queue counts, the receivables total and a page from the same filtered result. */
export async function listSales(db: Db, filters: SalesFilters) {
  const { type, from, to, q, partner, legacyStatus, today } = filters;
  const issueDate = {
    ...(from ? { gte: toDbDate(from) } : {}),
    ...(to ? { lte: toDbDate(to) } : {}),
  };
  const [invoices, receipts, trades] = await Promise.all([
    type === "receipt"
      ? []
      : db.invoice.findMany({
          where: {
            ...invoicesWhere({
              type: type === "advance" ? "invoice" : type,
              status: legacyStatus ?? (type === "all" ? "all" : "active"),
              partner,
            }),
            ...(type === "advance" ? { advance: true } : {}),
            issueDate,
          },
          select: saleSelect,
        }),
    type === "receipt" || (!legacyStatus && type === "all")
      ? db.receipt.findMany({
          where: {
            issueDate,
            ...(type === "receipt"
              ? { voidedAt: legacyStatus === "void" ? { not: null } : null }
              : {}),
            ...(partner
              ? {
                  OR: [
                    { invoice: { partnerId: partner } },
                    { recipientPartnerId: partner },
                    { journalEntry: { lines: { some: { partnerId: partner } } } },
                    { journalEntry: { manualOpenTrade: { partnerId: partner } } },
                  ],
                }
              : {}),
          },
          select: {
            id: true,
            journalEntry: {
              select: {
                description: true,
                lines: { where: { partnerId: { not: null } }, select: { partnerId: true } },
                manualOpenTrade: { select: { partnerId: true } },
              },
            },
            number: true,
            issueDate: true,
            amount: true,
            proviso: true,
            title: true,
            recipientPartnerId: true,
            recipientSnapshot: true,
            voidedAt: true,
            mailSchedules: {
              where: { status: { in: ["pending", "processing"] } },
              take: 1,
              select: { id: true },
            },
            delivery: { select: { sentAt: true, status: true } },
            invoice: {
              select: {
                id: true,
                number: true,
                partnerId: true,
                partner: { select: { name: true } },
              },
            },
          },
        })
      : [],
    filters.books !== false && !legacyStatus && (type === "all" || type === "invoice")
      ? listManualOpenTrades(db, "receivable", { status: "all", partnerId: partner })
      : [],
  ]);
  const needle = q?.toLowerCase();
  const matches = (...labels: (string | null)[]) =>
    !needle || labels.some((label) => label?.toLowerCase().includes(needle));
  const billing = await loadBillingCapacity(
    db,
    invoices.filter(
      ({ docType, status }) =>
        (docType === "quote" || docType === "delivery") && status !== "void" && status !== "draft",
    ),
  );
  const ordered = invoices.some((i) => i.docType === "quote")
    ? await orderHook()?.orderedQuotes(db)
    : undefined;
  const linked = invoices.flatMap((i) =>
    i.dealOrderId && i.docType === "delivery" ? [i.dealOrderId] : [],
  );
  const quantities = linked.length
    ? await orderHook()?.quantities(db, linked, "invoice")
    : undefined;
  const available = new Set(quantities?.filter((q) => q.remaining !== "0").map((q) => q.id));
  const rows: SalesRow[] = [];
  let outstanding = 0n;
  const advances = type === "advance" ? await advanceStates(db, invoices) : null;
  for (const invoice of invoices) {
    const partnerName =
      readRecipientSnapshot(invoice.recipientSnapshot)?.name ?? invoice.partner.name;
    const number = isDraftInvoiceNumber(invoice.number) ? null : invoice.number;
    if (!matches(partnerName, number, invoice.title)) continue;
    const dueDate = fromDbDateOrNull(invoice.dueDate);
    const balance = balanceOf(invoice);
    if (
      invoice.journalEntry?.status === "posted" &&
      (invoice.status === "issued" || invoice.status === "sent") &&
      balance !== null &&
      balance > 0n
    ) {
      outstanding += balance;
    }
    const orderedQuote = invoice.docType === "quote" && !!ordered?.has(invoice.id);
    const fullyBilled =
      invoice.docType === "delivery" && invoice.dealOrderId && quantities
        ? !readLines(invoice.lines).some(
            (line) => line.kind === "amount" && line.orderLineId && available.has(line.orderLineId),
          )
        : billing.get(invoice.id)?.remaining === 0n;
    const queue = orderedQuote
      ? "ordered"
      : invoiceQueue(invoice, balance, dueDate, today, fullyBilled);
    rows.push({
      id: invoice.id,
      type: invoice.docType,
      advance: invoice.advance,
      advanceState: advances?.get(invoice.id),
      number,
      title: invoice.title,
      partnerName,
      partnerId: invoice.partnerId,
      issueDate: fromDbDate(invoice.issueDate),
      dueDate,
      total: invoice.total,
      amount:
        queue === "overdue" || queue === "receivable" ? (balance ?? invoice.total) : invoice.total,
      status: invoice.status,
      sentAt: invoice.sentAt,
      missingCardLink: needsInvoiceCardLink(invoice, invoice.cardLink),
      mailScheduled: invoice.mailSchedules.length > 0,
      approvalPending: invoice.issueApproval?.status === "pending",
      converted: invoice.convertedTo.length > 0 || hasInvoice(invoice),
      invoiced: fullyBilled,
      orderedQuote,
      pricesIncludeTax: invoice.pricesIncludeTax,
      mailAttemptStatus: invoice.mailAttemptStatus,
      queue,
    });
  }
  for (const receipt of receipts) {
    const partnerName =
      readRecipientSnapshot(receipt.recipientSnapshot)?.name ??
      receipt.invoice?.partner.name ??
      "上様";
    const source = receipt.invoice?.number ?? receipt.journalEntry?.description ?? null;
    if (!matches(partnerName, receipt.number, source, receipt.proviso, receipt.title)) continue;
    const entryPartners = new Set(receipt.journalEntry?.lines.map(({ partnerId }) => partnerId));
    rows.push({
      id: receipt.id,
      invoiceId: receipt.invoice?.id ?? null,
      invoiceNumber: receipt.invoice?.number ?? null,
      type: "receipt",
      number: receipt.number,
      title: receipt.title ?? receipt.proviso,
      partnerName,
      partnerId:
        receipt.recipientPartnerId ??
        receipt.invoice?.partnerId ??
        receipt.journalEntry?.manualOpenTrade?.partnerId ??
        (entryPartners.size === 1 ? ([...entryPartners][0] ?? undefined) : undefined),
      issueDate: fromDbDate(receipt.issueDate),
      dueDate: null,
      amount: receipt.amount,
      status: receipt.voidedAt ? "void" : receipt.delivery?.sentAt ? "sent" : "issued",
      sentAt: receipt.delivery?.sentAt ?? null,
      mailScheduled: receipt.mailSchedules.length > 0,
      mailAttemptStatus: receipt.delivery?.status ?? null,
      queue:
        type === "all" || receipt.voidedAt ? null : receipt.delivery?.sentAt ? "sent" : "unsent",
    });
  }
  for (const trade of trades) {
    const origin = tradeOrigin(trade);
    const issueDate = origin.date;
    if ((from && issueDate < from) || (to && issueDate > to)) continue;
    const title = origin.title;
    if (!matches(trade.partner.name, title)) continue;
    const dueDate = fromDbDate(trade.dueDate);
    const active = origin.active;
    if (active && trade.balance > 0n) outstanding += trade.balance;
    if (type === "invoice" && !active) continue;
    rows.push({
      id: trade.id,
      type: "manual",
      number: trade.journalEntryId ? null : "引き継ぎ",
      title,
      partnerName: trade.partner.name,
      partnerId: trade.partnerId,
      issueDate,
      dueDate,
      total: trade.amount,
      amount: active && trade.balance > 0n ? trade.balance : trade.amount,
      status: active ? (trade.balance === 0n ? "paid" : "issued") : "void",
      sentAt: null,
      queue: active
        ? trade.balance === 0n
          ? "paid"
          : dueDate < today
            ? "overdue"
            : "receivable"
        : null,
    });
  }

  const counts = {
    draft: 0,
    unsent: 0,
    receivable: 0,
    remaining: 0,
    overdue: 0,
    paid: 0,
    all: rows.length,
    "awaiting-reply": 0,
    ordered: 0,
    "awaiting-invoice": 0,
    billed: 0,
    sent: 0,
  };
  function queues(row: SalesRow): SalesQueue[] {
    const states: SalesQueue[] = row.queue ? [row.queue] : [];
    if (type === "advance") {
      if (row.queue === "overdue") states.push("receivable");
      if (row.advanceState && row.advanceState.remaining > 0n) states.push("remaining");

      if (row.queue === "paid" && row.advanceState && row.advanceState.remaining > 0n)
        states.shift();
    }
    // An issued quote or delivery is actionable immediately, even before it is sent.
    if (
      (row.queue === "ordered" || row.queue === "billed" || row.type === "invoice") &&
      row.status === "issued" &&
      !row.sentAt &&
      !row.missingCardLink
    )
      states.push("unsent");
    if (row.queue === "unsent" && row.type === "quote") states.push("awaiting-reply");
    if (row.queue === "unsent" && row.type === "delivery") states.push("awaiting-invoice");
    return states;
  }
  for (const row of rows) {
    for (const state of queues(row)) counts[state]++;
  }
  const selected = rows.filter(
    (row) => filters.queue === "all" || queues(row).includes(filters.queue),
  );
  selected.sort((a, b) => {
    if (legacyStatus === "sent") {
      const bySent = (b.sentAt?.getTime() ?? 0) - (a.sentAt?.getTime() ?? 0);
      if (bySent !== 0) return bySent;
    }
    if (a.queue === "overdue" && b.queue === "overdue" && a.dueDate && b.dueDate) {
      const byDueDate = a.dueDate.localeCompare(b.dueDate);
      if (byDueDate !== 0) return byDueDate;
    }
    if (a.queue === "overdue" && b.queue !== "overdue") return -1;
    if (b.queue === "overdue" && a.queue !== "overdue") return 1;
    return b.issueDate.localeCompare(a.issueDate) || b.id.localeCompare(a.id);
  });
  const unpaid = rows.filter((row) => row.queue === "receivable" || row.queue === "overdue");
  const unpaidAmount = unpaid.reduce((sum, row) => sum + row.amount, 0n);
  const overdueAmount = unpaid.reduce(
    (sum, row) => (row.queue === "overdue" ? sum + row.amount : sum),
    0n,
  );
  const pageSize = 50;
  const total = selected.length;
  const queueAmount = selected.reduce((sum, row) => sum + row.amount, 0n);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(1, Math.min(filters.page, pageCount));
  return {
    rows: selected.slice((page - 1) * pageSize, page * pageSize),
    counts,
    advanceRemaining: rows.reduce((sum, row) => sum + (row.advanceState?.remaining ?? 0n), 0n),
    outstanding,
    queueAmount,
    unpaidAmount,
    overdueAmount,
    total,
    page,
    pageCount,
  };
}
