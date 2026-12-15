import { DOCUMENT_KIND_LABELS, type CalendarDate, type Money } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { listCalendarItems } from "./calendar";
import { fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import { ACTION_EVIDENCE_WHERE } from "./documents";
import { waitForOriginalWhere } from "./evidence-correspondence";
import { countOpenReceivableInvoices } from "./invoices";
import { PENDING_STATEMENT_WORK_WHERE } from "./statements";
import { listWalletBalanceRows } from "./year-end";

export type MonthlyReviewList = "statements" | "evidence" | "waiting" | "originals";
export const MONTHLY_REVIEW_PAGE_SIZE = 50;

function reviewScopes(from: CalendarDate, to: CalendarDate) {
  const range = { gte: toDbDate(from), lte: toDbDate(to) };
  return {
    statements: { ...PENDING_STATEMENT_WORK_WHERE, txnDate: range },
    evidence: { AND: [ACTION_EVIDENCE_WHERE, { OR: [{ txnDate: range }, { txnDate: null }] }] },
    waiting: { status: "waiting" as const, spentOn: range },
    originals: {
      ...waitForOriginalWhere,
      OR: [
        { document: { txnDate: range } },
        { document: { txnDate: null }, receivedOn: range },
        { document: { txnDate: null }, receivedOn: null },
      ],
    },
  };
}

/** The checks use the same scopes as their lists. Undated evidence remains visible in every month. */
export async function loadMonthlyReview(
  db: Db,
  from: CalendarDate,
  to: CalendarDate,
  today: CalendarDate,
) {
  const scope = reviewScopes(from, to);
  const [statements, evidence, waiting, originals, wallets, calendar, receivables] =
    await Promise.all([
      db.walletTransaction.count({ where: scope.statements }),
      db.document.count({ where: scope.evidence }),
      db.expenseWait.count({ where: scope.waiting }),
      db.documentEmail.count({ where: scope.originals }),
      listWalletBalanceRows(db, to),
      listCalendarItems(db),
      countOpenReceivableInvoices(db, today),
    ]);
  const balances = wallets.filter((wallet) =>
    wallet.difference === null
      ? ["bank", "card", "stripe"].includes(wallet.kind)
      : wallet.difference !== 0n,
  );
  const deadlines = calendar
    .flatMap((group) => group.open)
    .filter((item) => item.dueDate <= to && item.dueDate < today).length;
  return { statements, evidence, waiting, originals, balances, deadlines, receivables };
}

export interface MonthlyReviewItem {
  id: string;
  title: string;
  detail: string | null;
  date: CalendarDate | null;
  amount: Money | null;
  href: string;
}

export async function listMonthlyReviewItems(
  db: Db,
  kind: MonthlyReviewList,
  from: CalendarDate,
  to: CalendarDate,
  requestedPage: number,
): Promise<{ rows: MonthlyReviewItem[]; total: number; page: number; pageCount: number }> {
  const scope = reviewScopes(from, to);
  const total =
    kind === "statements"
      ? await db.walletTransaction.count({ where: scope.statements })
      : kind === "evidence"
        ? await db.document.count({ where: scope.evidence })
        : kind === "originals"
          ? await db.documentEmail.count({ where: scope.originals })
          : await db.expenseWait.count({ where: scope.waiting });
  const pageCount = Math.max(1, Math.ceil(total / MONTHLY_REVIEW_PAGE_SIZE));
  const page = Math.min(pageCount, Math.max(1, Math.trunc(requestedPage) || 1));
  const pagination = {
    skip: (page - 1) * MONTHLY_REVIEW_PAGE_SIZE,
    take: MONTHLY_REVIEW_PAGE_SIZE,
  };
  if (kind === "statements") {
    const rows = await db.walletTransaction.findMany({
      where: scope.statements,
      orderBy: [{ txnDate: "asc" }, { id: "asc" }],
      select: {
        id: true,
        txnDate: true,
        descriptionRaw: true,
        amount: true,
        wallet: { select: { id: true, name: true } },
      },
      ...pagination,
    });
    return {
      total,
      page,
      pageCount,
      rows: rows.map((row) => ({
        id: row.id,
        title: row.descriptionRaw,
        detail: row.wallet.name,
        date: fromDbDate(row.txnDate),
        amount: row.amount,
        href: `/actions/statements?${new URLSearchParams({ wallet: row.wallet.id, item: row.id }).toString()}`,
      })),
    };
  }
  if (kind === "evidence") {
    const rows = await db.document.findMany({
      where: scope.evidence,
      orderBy: [{ txnDate: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      select: {
        id: true,
        txnDate: true,
        note: true,
        originalName: true,
        kind: true,
        partnerName: true,
        amount: true,
      },
      ...pagination,
    });
    return {
      total,
      page,
      pageCount,
      rows: rows.map((row) => ({
        id: row.id,
        title: row.note || row.originalName || DOCUMENT_KIND_LABELS[row.kind],
        detail: row.partnerName,
        date: fromDbDateOrNull(row.txnDate),
        amount: row.amount,
        href: `/documents/${row.id}`,
      })),
    };
  }
  if (kind === "originals") {
    const rows = await db.documentEmail.findMany({
      where: scope.originals,
      orderBy: [{ originalDueDate: { sort: "asc", nulls: "last" } }, { documentId: "asc" }],
      select: {
        documentId: true,
        subject: true,
        originalDueDate: true,
        receivedOn: true,
        document: { select: { originalName: true, txnDate: true, amount: true } },
      },
      ...pagination,
    });
    return {
      total,
      page,
      pageCount,
      rows: rows.map((row) => ({
        id: row.documentId,
        title: row.subject ?? row.document.originalName ?? "原本待ちの証憑",
        detail: row.originalDueDate ? `取得期限 ${fromDbDate(row.originalDueDate)}` : null,
        date: fromDbDateOrNull(row.document.txnDate ?? row.receivedOn),
        amount: row.document.amount,
        href: `/books/evidence/${row.documentId}`,
      })),
    };
  }
  const rows = await db.expenseWait.findMany({
    where: scope.waiting,
    orderBy: [{ spentOn: "asc" }, { id: "asc" }],
    select: { id: true, spentOn: true, description: true, partnerName: true, amount: true },
    ...pagination,
  });
  return {
    total,
    page,
    pageCount,
    rows: rows.map((row) => ({
      id: row.id,
      title: row.description,
      detail: row.partnerName,
      date: fromDbDate(row.spentOn),
      amount: row.amount,
      href: `/expenses/waiting?id=${encodeURIComponent(row.id)}`,
    })),
  };
}
