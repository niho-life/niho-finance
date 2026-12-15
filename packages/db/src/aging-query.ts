import { defaultPayableDueDate, type CalendarDate } from "@niho-finance/ledger";
import {
  buildAgingReport,
  type AgingSide,
  type AgingTrade,
  type ReportSource,
} from "@niho-finance/reports";
import type { Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import { readPayments } from "./invoices";

const termsSelect = {
  paymentClosingDay: true,
  paymentDueMonths: true,
  paymentDueDay: true,
} as const;

function agingDueDate(
  date: Date,
  due: Date | null,
  partner: {
    paymentClosingDay: number | null;
    paymentDueMonths: number | null;
    paymentDueDay: number | null;
  } | null,
) {
  const madeOn = fromDbDate(date);
  const dueDate = fromDbDateOrNull(due);
  if (dueDate) return dueDate;
  if (
    partner &&
    partner.paymentClosingDay !== null &&
    partner.paymentDueMonths !== null &&
    partner.paymentDueDay !== null
  ) {
    return defaultPayableDueDate(madeOn, {
      closingDay: partner.paymentClosingDay,
      dueMonths: partner.paymentDueMonths,
      dueDay: partner.paymentDueDay,
    });
  }
  return madeOn;
}

export async function loadAgingReport(
  db: Db,
  source: ReportSource,
  side: AgingSide,
  asOf: CalendarDate,
) {
  const [manual, invoices, payables] = await Promise.all([
    db.manualOpenTrade.findMany({
      where: { direction: side, journalEntry: { entryDate: { lte: toDbDate(asOf) } } },
      select: {
        id: true,
        journalEntryId: true,
        dueDate: true,
        journalEntry: { select: { description: true } },
        settlements: { select: { journalEntryId: true, amount: true } },
      },
    }),
    side === "receivable"
      ? db.invoice.findMany({
          where: { docType: "invoice", journalEntry: { entryDate: { lte: toDbDate(asOf) } } },
          select: {
            id: true,
            number: true,
            title: true,
            journalEntryId: true,
            issueDate: true,
            dueDate: true,
            payments: true,
            partner: { select: termsSelect },
          },
        })
      : [],
    side === "payable"
      ? db.document.findMany({
          where: { payableEntry: { entryDate: { lte: toDbDate(asOf) } } },
          select: {
            id: true,
            payableEntryId: true,
            payableDueDate: true,
            originalName: true,
            payableEntry: { select: { entryDate: true } },
            partner: { select: termsSelect },
            links: { select: { journalEntryId: true } },
          },
          orderBy: [{ status: "asc" }, { uploadedAt: "desc" }, { id: "asc" }],
        })
      : [],
  ]);
  const debts: AgingTrade[] = manual.map((row) => ({
    entryId: row.journalEntryId,
    title: row.journalEntry.description,
    dueDate: fromDbDate(row.dueDate),
    href: `/entries/${row.journalEntryId}`,
    payments: row.settlements.map(({ journalEntryId, amount }) => ({
      entryId: journalEntryId,
      amount,
    })),
  }));
  for (const row of invoices) {
    if (!row.journalEntryId) continue;
    debts.push({
      entryId: row.journalEntryId,
      title: row.title ? `${row.number} ${row.title}` : row.number,
      dueDate: agingDueDate(row.issueDate, row.dueDate, row.partner),
      href: `/sales/invoices/${row.id}`,
      payments: readPayments(row.payments).map((payment) => ({
        entryId: payment.journalEntryId,
        amount: BigInt(payment.amount) + BigInt(payment.fee),
      })),
    });
  }
  const payablesByEntry = new Map<string, AgingTrade>();
  for (const row of payables) {
    if (!row.payableEntryId || !row.payableEntry) continue;
    const payments = row.links.flatMap(({ journalEntryId }) =>
      journalEntryId && journalEntryId !== row.payableEntryId ? [{ entryId: journalEntryId }] : [],
    );
    const existing = payablesByEntry.get(row.payableEntryId);
    if (existing) {
      const matched = new Set(existing.payments.map(({ entryId }) => entryId));
      existing.payments = [
        ...existing.payments,
        ...payments.filter(({ entryId }) => !matched.has(entryId)),
      ];
      continue;
    }
    payablesByEntry.set(row.payableEntryId, {
      entryId: row.payableEntryId,
      title: row.originalName ?? "受領請求書",
      href: `/payables/${row.id}`,
      dueDate: agingDueDate(row.payableEntry.entryDate, row.payableDueDate, row.partner),
      payments,
    });
  }
  return buildAgingReport(source, side, asOf, [...debts, ...payablesByEntry.values()]);
}
