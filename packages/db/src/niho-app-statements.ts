import { firstOpenDate, type CalendarDate } from "@niho-finance/ledger";
import type { WalletTransaction } from "./prisma";
import type { Db } from "./audit";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import {
  nihoAppDescription,
  nihoAppRevisionSchema,
  nihoAppSignedYen,
  type NihoAppRevision,
} from "./niho-app-feed";
import { isAppliedNihoAppRevision, isWalletMovement } from "./niho-app-sync";
import { toFiscalYearContext } from "./fiscal-year-read";

type Statement = Pick<
  WalletTransaction,
  "id" | "externalId" | "category" | "raw" | "txnDate" | "journalEntryId"
>;

export interface NihoAppStatementHint {
  categoryKey: string | null;
  categoryName: string | null;
  taxCategoryCode: string | null;
  billing: boolean;
  salesRefund: boolean;
}

export interface NihoAppCorrection {
  version: number;
  reversalDate: CalendarDate | null;
  replacement: {
    entryDate: CalendarDate | null;
    transactionDate: CalendarDate;
    amount: string;
    description: string;
    taxCategoryCode: string | null;
    categoryName: string | null;
    walletName: string | null;
  } | null;
}

function stripeIds(row: Statement): string[] {
  if (
    !row.externalId.startsWith("txn_") ||
    !row.raw ||
    typeof row.raw !== "object" ||
    Array.isArray(row.raw)
  )
    return [];
  const { source, paymentIntentId, invoiceId } = row.raw;
  if (row.category === "refund" || row.category === "payment_refund") {
    return typeof source === "string" && source.startsWith("re_") ? [source] : [];
  }
  if (row.category !== "charge" && row.category !== "payment") return [];
  return [
    ...(typeof source === "string" && /^(ch|pi)_/.test(source) ? [source] : []),
    ...(typeof paymentIntentId === "string" && paymentIntentId.startsWith("pi_")
      ? [paymentIntentId]
      : []),
    ...(typeof invoiceId === "string" && invoiceId.startsWith("in_") ? [invoiceId] : []),
  ];
}

function hintOf(revision: NihoAppRevision): NihoAppStatementHint | null {
  if (revision.kind === "cancelled") return null;
  return {
    categoryKey: revision.categoryKey,
    categoryName: revision.categoryName,
    taxCategoryCode: revision.taxCategoryCode,
    billing: revision.kind === "stripe" || revision.type === "sale" || revision.type === "refund",
    salesRefund: revision.kind === "movement" ? revision.type === "refund" : !!revision.refundId,
  };
}

export async function loadNihoAppStatementInfo(db: Db, rows: readonly Statement[]) {
  const byStripe = new Map(rows.map((row) => [row.id, stripeIds(row)]));
  const aliases = [...new Set([...byStripe.values()].flat())];
  const movementIds = rows
    .filter((row) => row.externalId.startsWith("niho_app:"))
    .map((row) => row.id);
  const hints = new Map<string, NihoAppStatementHint>();
  const corrections = new Map<string, NihoAppCorrection>();
  const bankMatches = new Map<string, "matched" | "changed" | "cancelled">();
  if (rows.length === 0) return { hints, corrections, bankMatches };

  const records = await db.nihoAppRecord.findMany({
    where: {
      OR: [
        { stripeIds: { hasSome: aliases } },
        { walletTransactionId: { in: movementIds } },
        { matchedTransactionId: { in: rows.map((row) => row.id) } },
      ],
    },
    select: {
      revision: true,
      stripeIds: true,
      walletTransactionId: true,
      matchedTransactionId: true,
      matchedVersion: true,
      version: true,
      spotId: true,
    },
  });

  const rowById = new Map(rows.map((row) => [row.id, row]));
  const stripeHints = new Map<string, NihoAppStatementHint[]>();
  const adjustments: { row: Statement; revision: NihoAppRevision; spotId: string }[] = [];
  for (const record of records) {
    const revision = nihoAppRevisionSchema.safeParse(record.revision);
    if (!revision.success) continue;
    const hint = hintOf(revision.data);
    if (record.matchedTransactionId) {
      const current = record.matchedVersion === record.version;
      bankMatches.set(
        record.matchedTransactionId,
        current ? "matched" : revision.data.kind === "cancelled" ? "cancelled" : "changed",
      );
      if (current && hint) hints.set(record.matchedTransactionId, hint);
    }
    const row = record.walletTransactionId ? rowById.get(record.walletTransactionId) : null;
    if (row) {
      if (isAppliedNihoAppRevision(row.externalId, record.version)) {
        if (hint) hints.set(row.id, hint);
      } else if (row.journalEntryId) {
        adjustments.push({ row, revision: revision.data, spotId: record.spotId });
      }
    }
    if (revision.data.kind === "stripe" && hint) {
      for (const id of record.stripeIds) {
        const list = stripeHints.get(id) ?? [];
        if (list.length === 0) stripeHints.set(id, list);
        list.push(hint);
      }
    }
  }

  for (const [rowId, ids] of byStripe) {
    for (const id of ids) {
      const matches = stripeHints.get(id);
      if (!matches?.length) continue;
      const [first] = matches;
      if (first) {
        const agree = matches.every(
          (match) =>
            match.categoryKey === first.categoryKey &&
            match.taxCategoryCode === first.taxCategoryCode,
        );
        hints.set(
          rowId,
          agree
            ? first
            : {
                ...first,
                categoryKey: null,
                categoryName: null,
                taxCategoryCode: null,
              },
        );
      }
      // Prefer a charge ID, then a payment intent ID, then an invoice ID.
      break;
    }
  }

  if (adjustments.length > 0) {
    const years = await db.fiscalYear.findMany({ orderBy: { startDate: "asc" } });
    const journals = await db.journalEntry.findMany({
      where: {
        id: {
          in: adjustments.flatMap(({ row }) => (row.journalEntryId ? [row.journalEntryId] : [])),
        },
      },
      select: { id: true, entryDate: true, status: true },
    });
    const journalById = new Map(journals.map((entry) => [entry.id, entry]));
    const links = await db.nihoAppWalletLink.findMany({
      where: {
        spotId: { in: adjustments.map(({ spotId }) => spotId) },
        wallet: { isActive: true },
      },
      select: { spotId: true, method: true, wallet: { select: { name: true } } },
    });
    const openDate = (date: CalendarDate) => {
      for (const year of years) {
        if (toDbDate(date) > year.endDate || year.status !== "open") continue;
        const first = firstOpenDate(toFiscalYearContext(year));
        if (first) return date < first ? first : date;
      }
      return null;
    };
    for (const { row, revision, spotId } of adjustments) {
      const prior = row.journalEntryId ? journalById.get(row.journalEntryId) : null;
      if (prior?.status !== "posted") continue;
      const reversalDate = openDate(fromDbDate(prior.entryDate));
      const movement = isWalletMovement(revision) ? revision : null;
      const transactionDate = movement ? todayInJapan(new Date(movement.occurredAt)) : null;
      const replacementDate = transactionDate
        ? openDate(reversalDate && reversalDate > transactionDate ? reversalDate : transactionDate)
        : null;
      corrections.set(row.id, {
        version: revision.version,
        reversalDate,
        replacement:
          movement && transactionDate
            ? {
                entryDate: replacementDate,
                transactionDate,
                amount: nihoAppSignedYen(movement).toString(),
                description: nihoAppDescription(movement),
                taxCategoryCode: movement.taxCategoryCode,
                categoryName: movement.categoryName,
                walletName:
                  links.find((link) => link.spotId === spotId && link.method === movement.method)
                    ?.wallet.name ?? null,
              }
            : null,
      });
    }
  }
  return { hints, corrections, bankMatches };
}
