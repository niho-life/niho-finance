import { carriedTradeCutoff } from "./carried-trades";
import { journalSummary } from "./trade-origin";
import { tradeOrigin } from "./trade-origin";
import { defaultPayableDueDate, isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import {
  buildAgingReport,
  type AgingSide,
  type AgingTrade,
  type ReportSource,
} from "@niho-finance/reports";
import type { Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { readPayments, billingTerms, loadBillingSettings } from "./invoices";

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
  const cutoff = await carriedTradeCutoff(db);
  const from = cutoff.imported ? cutoff.date : cutoff.start;
  const [manual, invoices, payableTrades] = await Promise.all([
    db.manualOpenTrade.findMany({
      where: {
        direction: side,
        voidedAt: null,
        OR: [
          { journalEntry: { entryDate: { lte: toDbDate(asOf) } } },
          ...(asOf >= from ? [{ journalEntryId: null }] : []),
        ],
      },
      include: {
        journalEntry: { select: journalSummary },
        partner: { select: { mergedIntoId: true } },
        settlements: { select: { journalEntryId: true, amount: true } },
      },
    }),
    side === "receivable"
      ? db.invoice.findMany({
          where: {
            docType: "invoice",
            advance: false,
            journalEntry: { entryDate: { lte: toDbDate(asOf) } },
          },
          select: {
            id: true,
            number: true,
            title: true,
            journalEntryId: true,
            journalEntry: { select: { entryDate: true } },
            dueDate: true,
            payments: true,
            partner: {
              select: { billingClosingDay: true, billingDueMonths: true, billingDueDay: true },
            },
          },
        })
      : [],
    side === "payable" ? loadPayableTrades(db, source, asOf) : [],
  ]);
  const debts: AgingTrade[] = manual.map((row) => {
    const origin = tradeOrigin(row);
    return {
      entryId: row.journalEntryId ?? row.id,
      ...(!origin.entry && origin.accountId
        ? {
            carried: {
              accountId: origin.accountId,
              partnerId: row.partner.mergedIntoId ?? row.partnerId,
              date: origin.date,
              cutoff: cutoff.date,
              from,
              amount: row.amount,
            },
          }
        : {}),
      title: origin.title,
      dueDate: fromDbDate(row.dueDate),
      href: origin.href,
      payments: row.settlements.map(({ journalEntryId, amount }) => ({
        entryId: journalEntryId,
        amount,
      })),
    };
  });
  const billing = invoices.some((row) => !row.dueDate) ? await loadBillingSettings(db) : undefined;
  for (const row of invoices) {
    if (!row.journalEntryId || !row.journalEntry) continue;
    debts.push({
      entryId: row.journalEntryId,
      title: row.title ? `${row.number} ${row.title}` : row.number,
      dueDate:
        fromDbDateOrNull(row.dueDate) ??
        defaultPayableDueDate(
          fromDbDate(row.journalEntry.entryDate),
          billingTerms(row.partner, billing),
        ),
      href: `/sales/invoices/${row.id}`,
      payments: readPayments(row.payments)
        .filter((p) => p.kind !== "refund")
        .map((payment) => ({
          entryId: payment.applicationEntryId ?? payment.journalEntryId,
          amount: BigInt(payment.amount) + BigInt(payment.fee),
        })),
    });
  }
  return buildAgingReport(source, side, asOf, [...debts, ...payableTrades]);
}

function payableAuditSnapshot(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("entryId" in value) ||
    typeof value.entryId !== "string"
  )
    return null;
  const dueDate = "dueDate" in value && isCalendarDate(value.dueDate) ? value.dueDate : null;
  return { entryId: value.entryId, dueDate };
}

async function loadPayableTrades(
  db: Db,
  source: ReportSource,
  asOf: CalendarDate,
): Promise<AgingTrade[]> {
  const entries = new Map(
    source.entries.filter(({ entryDate }) => entryDate <= asOf).map((entry) => [entry.id, entry]),
  );
  const history = await db.auditLog.findMany({
    where: { entity: "payable", action: { in: ["payable.register", "payable.update"] } },
    select: { at: true, action: true, entityId: true, before: true, after: true },
    orderBy: [{ at: "asc" }, { id: "asc" }],
  });
  const historical = new Map<string, Map<string, CalendarDate | null>>();
  for (const event of history) {
    if (!event.entityId) continue;
    const versions = historical.get(event.entityId) ?? new Map<string, CalendarDate | null>();
    const before = payableAuditSnapshot(event.before);
    const after = payableAuditSnapshot(event.after);
    if (before && entries.has(before.entryId) && !versions.has(before.entryId)) {
      versions.set(before.entryId, before.dueDate);
    }
    if (
      after &&
      entries.has(after.entryId) &&
      (event.action === "payable.register" || todayInJapan(event.at) <= asOf)
    ) {
      versions.set(after.entryId, after.dueDate);
    }
    if (versions.size) historical.set(event.entityId, versions);
  }
  const payables = await db.document.findMany({
    where: {
      OR: [
        { payableEntry: { entryDate: { lte: toDbDate(asOf) } } },
        { id: { in: [...historical.keys()] } },
      ],
    },
    select: {
      id: true,
      payableEntryId: true,
      payableDueDate: true,
      originalName: true,
      partner: { select: termsSelect },
      links: { select: { journalEntryId: true } },
    },
    orderBy: [{ uploadedAt: "asc" }, { id: "asc" }],
  });
  const payablesByEntry = new Map<string, AgingTrade>();
  for (const row of payables) {
    const versions = historical.get(row.id) ?? new Map<string, CalendarDate | null>();
    if (
      row.payableEntryId &&
      entries.has(row.payableEntryId) &&
      !versions.has(row.payableEntryId)
    ) {
      versions.set(row.payableEntryId, fromDbDateOrNull(row.payableDueDate));
    }
    const payments = row.links.flatMap(({ journalEntryId }) =>
      journalEntryId && !versions.has(journalEntryId) ? [{ entryId: journalEntryId }] : [],
    );
    for (const [entryId, dueDate] of versions) {
      const entry = entries.get(entryId);
      if (!entry) continue;
      const existing = payablesByEntry.get(entryId);
      if (existing) {
        const matched = new Set(existing.payments.map((item) => item.entryId));
        existing.payments = [
          ...existing.payments,
          ...payments.filter((item) => !matched.has(item.entryId)),
        ];
        if (row.payableEntryId === entryId) existing.href = `/payables/${row.id}`;
        continue;
      }
      payablesByEntry.set(entryId, {
        entryId,
        title: row.originalName ?? "受領請求書",
        href: row.payableEntryId === entryId ? `/payables/${row.id}` : `/entries/${entryId}`,
        dueDate: dueDate ?? agingDueDate(toDbDate(entry.entryDate), null, row.partner),
        payments,
      });
    }
  }
  return [...payablesByEntry.values()];
}
