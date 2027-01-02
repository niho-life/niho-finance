import { payrollRedactions, type PayrollVisibility } from "./payroll-privacy";
/**
 * Reads for the reports, the home and the exports (14-reports §13). Everything the reports show
 * is derived by `@niho-finance/reports` from what is loaded here; nothing is stored. Exports are
 * recorded in the audit log (`export.download`, 01-domain-model §8).
 */
import { addDays, DOCUMENT_KIND_LABELS, type CalendarDate } from "@niho-finance/ledger";
import type {
  ArchiveDocument,
  BackupDocument,
  BackupSource,
  BackupWalletTransaction,
  ReportEntry,
  ReportEvidence,
  ReportSource,
  WalletStatus,
} from "@niho-finance/reports";
import type { Prisma } from "./prisma";
import { isContentWithheld } from "./document-content";
import { DOCUMENT_ARCHIVE_SCOPE } from "./document-split-scope";
import type { Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import { requireCompanyRow } from "./settings-read";
import { EXPORT_AUDIT_ACTION, type ExportLogInput } from "./export-log";

const entrySelect = {
  id: true,
  fiscalYearId: true,
  no: true,
  entryDate: true,
  description: true,
  kind: true,
  sourceKind: true,
  sourceId: true,
  reversalOf: { select: { no: true } },
  status: true,
  reversalOfId: true,
  replacedById: true,
  voidReason: true,
  lines: {
    orderBy: { lineNo: "asc" as const },
    select: {
      lineNo: true,
      side: true,
      accountId: true,
      subAccountId: true,
      amount: true,
      taxCategoryCode: true,
      taxAmount: true,
      segmentId: true,
      partnerId: true,
      description: true,
      memoTags: { select: { memoTagId: true } },
    },
  },
} satisfies Prisma.JournalEntrySelect;

type EntryRow = Prisma.JournalEntryGetPayload<{ select: typeof entrySelect }>;

function toReportEntry(
  row: EntryRow,
  canonical: ReadonlyMap<string, string>,
  label?: string,
): ReportEntry {
  return {
    id: row.id,
    fiscalYearId: row.fiscalYearId,
    no: row.no,
    entryDate: fromDbDate(row.entryDate),
    description: label ?? row.description,
    kind: row.kind,
    sourceKind: row.sourceKind,
    status: row.status,
    reversalOfId: row.reversalOfId,
    replacedById: row.replacedById,
    voidReason: label ? null : row.voidReason,
    lines: row.lines.map((line) => ({
      lineNo: line.lineNo,
      side: line.side,
      accountId: line.accountId,
      subAccountId: line.subAccountId,
      amount: line.amount,
      taxCategoryCode: line.taxCategoryCode,
      taxAmount: line.taxAmount,
      segmentId: line.segmentId,
      partnerId: line.partnerId ? (canonical.get(line.partnerId) ?? line.partnerId) : null,
      description: label ? null : line.description,
      memoTagIds: line.memoTags.map((tag) => tag.memoTagId),
    })),
  };
}

/**
 * The whole book for the reports: master data and every entry with its lines. v1 reads it all on
 * every request (a few thousand entries at most); narrow it by year when that gets slow.
 */
export async function loadReportSource(
  db: Db,
  options: PayrollVisibility & {
    includeAssetPresence?: boolean;
    evidence?: boolean;
    evidenceCandidates?: boolean;
    entryIds?: string[];
  } = {},
): Promise<ReportSource> {
  const company = await requireCompanyRow(db);
  const fiscalYears = await db.fiscalYear.findMany({ orderBy: { no: "asc" } });
  const accountsWithAssets = options.includeAssetPresence
    ? await db.account.findMany({
        orderBy: { code: "asc" },
        include: { _count: { select: { fixedAssets: { where: { voidedAt: null } } } } },
      })
    : null;
  const accounts = accountsWithAssets ?? (await db.account.findMany({ orderBy: { code: "asc" } }));
  const subAccounts = await db.subAccount.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  const segments = await db.segment.findMany({ orderBy: { sortOrder: "asc" } });
  const partners = await db.partner.findMany({
    select: { id: true, name: true, mergedIntoId: true },
    orderBy: { name: "asc" },
  });
  const canonical = new Map(
    partners.map((partner) => [partner.id, partner.mergedIntoId ?? partner.id]),
  );
  const taxCategories = await db.taxCategory.findMany({ select: { code: true, name: true } });
  const memoTags = await db.memoTag.findMany({ select: { id: true, name: true } });
  const wallets = await db.wallet.findMany({ orderBy: { createdAt: "asc" } });
  const entries = await db.journalEntry.findMany({
    where: options.entryIds ? { id: { in: options.entryIds } } : undefined,
    select: entrySelect,
    orderBy: [{ entryDate: "asc" }, { no: "asc" }],
  });
  const labels = await payrollRedactions(db, entries, options);
  const evidence = options.evidence ? await loadReportEvidence(db) : null;
  const evidenceCandidates: ReportEvidence[] = options.evidenceCandidates
    ? (
        await db.document.findMany({
          where: {
            status: "inbox",
            txnDate: { not: null },
            amount: { not: null },
            splitChildren: { none: {} },
            relatedEvidenceId: null,
            links: { none: {} },
          },
          select: { id: true, txnDate: true, amount: true, originalName: true, kind: true },
          orderBy: [{ txnDate: "asc" }, { id: "asc" }],
        })
      ).flatMap((row) =>
        row.txnDate && row.amount !== null
          ? [
              {
                id: row.id,
                date: fromDbDate(row.txnDate),
                amount: row.amount,
                title: row.originalName ?? DOCUMENT_KIND_LABELS[row.kind],
              },
            ]
          : [],
      )
    : [];
  return {
    company: { name: company.name, foundedOn: fromDbDate(company.foundedOn) },
    ...(accountsWithAssets
      ? { hasFixedAssets: accountsWithAssets.some((account) => account._count.fixedAssets > 0) }
      : {}),
    fiscalYears: fiscalYears.map((year) => ({
      id: year.id,
      no: year.no,
      startDate: fromDbDate(year.startDate),
      endDate: fromDbDate(year.endDate),
      lockedThrough: fromDbDateOrNull(year.lockedThrough),
      status: year.status,
      consumptionTax: year.consumptionTax,
      accountingMethod: year.accountingMethod,
    })),
    accounts: accounts.map((account) => ({
      id: account.id,
      standardChart: account.standardChart,
      code: account.code,
      name: account.name,
      kind: account.kind,
      group: account.group,
      isCashLike: account.isCashLike,
      cashflowCategory: account.cashflowCategory,
      planningRole: account.planningRole,
      isActive: account.isActive,
      sortOrder: account.sortOrder,
    })),
    subAccounts: subAccounts.map((sub) => ({
      id: sub.id,
      accountId: sub.accountId,
      name: sub.name,
      isActive: sub.isActive,
      sortOrder: sub.sortOrder,
      partnerId: sub.partnerId ? (canonical.get(sub.partnerId) ?? sub.partnerId) : null,
    })),
    segments: segments.map((segment) => ({
      id: segment.id,
      code: segment.code,
      name: segment.name,
      isActive: segment.isActive,
      sortOrder: segment.sortOrder,
    })),
    partners: partners.map(({ id, name }) => ({ id, name })),
    taxCategories,
    memoTags,
    wallets: wallets.map((wallet) => ({
      id: wallet.id,
      name: wallet.name,
      kind: wallet.kind,
      accountId: wallet.accountId,
      subAccountId: wallet.subAccountId,
      isActive: wallet.isActive,
    })),
    entries: entries.map((entry) => ({
      ...toReportEntry(entry, canonical, labels.get(entry.id)),
      ...(evidence ? { evidenceIds: [...(evidence.get(entry.id) ?? [])] } : {}),
    })),
    ...(options.evidenceCandidates ? { evidenceCandidates } : {}),
  };
}

async function loadReportEvidence(db: Db): Promise<Map<string, Set<string>>> {
  const [links, invoices, receipts, payables] = await Promise.all([
    db.documentLink.findMany({
      where: { document: { status: { not: "voided" } } },
      select: {
        documentId: true,
        journalEntryId: true,
        walletTransaction: { select: { journalEntryId: true } },
        invoice: { select: { journalEntryId: true } },
      },
    }),
    db.invoice.findMany({
      where: { journalEntryId: { not: null }, pdfDocument: { status: { not: "voided" } } },
      select: { journalEntryId: true, pdfDocumentId: true },
    }),
    db.receipt.findMany({
      where: {
        journalEntryId: { not: null },
        voidedAt: null,
        pdfDocument: { status: { not: "voided" } },
      },
      select: { journalEntryId: true, pdfDocumentId: true },
    }),
    db.document.findMany({
      where: { payableEntryId: { not: null }, status: { not: "voided" } },
      select: { id: true, payableEntryId: true },
    }),
  ]);
  const evidence = new Map<string, Set<string>>();
  function attach(entryId: string | null | undefined, documentId: string | null) {
    if (!entryId || !documentId) return;
    const ids = evidence.get(entryId) ?? new Set<string>();
    ids.add(documentId);
    evidence.set(entryId, ids);
  }
  for (const link of links)
    attach(
      link.journalEntryId ?? link.walletTransaction?.journalEntryId ?? link.invoice?.journalEntryId,
      link.documentId,
    );
  for (const row of [...invoices, ...receipts]) attach(row.journalEntryId, row.pdfDocumentId);
  for (const row of payables) attach(row.payableEntryId, row.id);
  return evidence;
}

function bankApiStatusOf(value: string | null): WalletStatus["bankApiStatus"] {
  return value === "authorized" || value === "connected" || value === "reauth_required"
    ? value
    : null;
}

export async function loadReceiptPending(db: Db, period: { from: CalendarDate; to: CalendarDate }) {
  const rows = await db.walletTransaction.groupBy({
    by: ["walletId"],
    where: {
      cancelledAt: null,
      status: "pending",
      txnDate: { gte: toDbDate(period.from), lte: toDbDate(period.to) },
      wallet: { isActive: true, kind: { in: ["stripe", "other"] } },
    },
    _count: { _all: true },
  });
  return rows.map(({ walletId, _count }) => ({ walletId, pendingCount: _count._all }));
}

function laterOf(a: Date | null, b: Date | null): Date | null {
  if (a === null) return b;
  if (b === null) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

/**
 * What the statements know about each active wallet (14-reports §6): pending lines, syncs,
 * balances. A bank API balance dated on or before `through` and not before the last line stands
 * for the statement balance (19-bank-api §4): the bank's own answer, whatever the order of the
 * day's lines.
 */
export async function loadWalletStatus(
  db: Db,
  options: { through: CalendarDate },
): Promise<WalletStatus[]> {
  const wallets = await db.wallet.findMany({
    where: { isActive: true },
    select: {
      id: true,
      stripeAccount: { select: { lastSyncedAt: true } },
      bankApiStatus: true,
      bankApiLastSyncedAt: true,
      bankApiBalance: true,
      bankApiBalanceDate: true,
    },
    orderBy: { createdAt: "asc" },
  });
  const pending = await db.walletTransaction.groupBy({
    by: ["walletId"],
    where: { cancelledAt: null, status: "pending" },
    _count: { _all: true },
  });
  const pendingByWallet = new Map(pending.map((row) => [row.walletId, row._count._all]));
  const through = toDbDate(options.through);
  const rows: WalletStatus[] = [];
  for (const wallet of wallets) {
    const lastStatement = await db.walletTransaction.findFirst({
      where: {
        cancelledAt: null,
        walletId: wallet.id,
        balanceAfter: { not: null },
        txnDate: { lte: through },
      },
      orderBy: [{ txnDate: "desc" }, { createdAt: "desc" }],
      select: { txnDate: true, balanceAfter: true },
    });
    // A batch with an error is a sync that failed (429, a network error, …): it imported nothing,
    // so it is not the last import (the card would show the failure as the last sync).
    const lastImport = await db.importBatch.findFirst({
      where: { walletId: wallet.id, error: null, cancelledAt: null },
      orderBy: { executedAt: "desc" },
      select: { executedAt: true },
    });
    let statement =
      lastStatement && lastStatement.balanceAfter !== null
        ? { date: fromDbDate(lastStatement.txnDate), balanceAfter: lastStatement.balanceAfter }
        : null;
    if (wallet.bankApiBalance !== null && wallet.bankApiBalanceDate !== null) {
      const date = fromDbDate(wallet.bankApiBalanceDate);
      if (date <= options.through && (statement === null || date >= statement.date)) {
        statement = { date, balanceAfter: wallet.bankApiBalance };
      }
    }
    rows.push({
      walletId: wallet.id,
      pendingCount: pendingByWallet.get(wallet.id) ?? 0,
      lastSyncedAt: laterOf(wallet.stripeAccount?.lastSyncedAt ?? null, wallet.bankApiLastSyncedAt),
      lastImportedAt: lastImport?.executedAt ?? null,
      lastStatement: statement,
      bankApiStatus: bankApiStatusOf(wallet.bankApiStatus),
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Exports: audit log (14-reports §10)
// ---------------------------------------------------------------------------

export interface ExportLogRow extends ExportLogInput {
  id: string;
  at: Date;
  actor: string;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** The latest exports (the settings page's 「最近の書き出し」). */
export async function listRecentExports(db: Db, limit = 20): Promise<ExportLogRow[]> {
  const rows = await db.auditLog.findMany({
    where: { action: EXPORT_AUDIT_ACTION },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    take: limit,
  });
  return rows.map((row) => {
    const after = (row.after ?? {}) as Record<string, unknown>;
    return {
      id: row.id,
      at: row.at,
      actor: row.actor,
      kind: text(after.kind) ?? "",
      format: text(after.format) ?? "",
      fiscalYearNo: typeof after.fiscalYearNo === "number" ? after.fiscalYearNo : null,
      from: text(after.from) as CalendarDate | null,
      to: text(after.to) as CalendarDate | null,
      segment: text(after.segment),
      encoding: text(after.encoding),
    };
  });
}

// ---------------------------------------------------------------------------
// Documents archive and backup (14-reports §10, §11.5)
// ---------------------------------------------------------------------------

const DOCUMENT_STATUS_LABELS: Readonly<Record<string, string>> = {
  inbox: "未紐づけ",
  linked: "紐づけ済み",
  voided: "無効",
};

const documentSelect = {
  id: true,
  kind: true,
  storageKey: true,
  sha256: true,
  mime: true,
  byteSize: true,
  originalName: true,
  uploadedAt: true,
  txnDate: true,
  amount: true,
  partnerId: true,
  partnerName: true,
  invoiceRegistrationNumber: true,
  status: true,
  partner: { select: { name: true } },
  links: {
    select: {
      walletTransactionId: true,
      journalEntry: { select: { id: true, no: true } },
    },
  },
} satisfies Prisma.DocumentSelect;

type DocumentRow = Prisma.DocumentGetPayload<{ select: typeof documentSelect }>;

/** Documents dated (or, without a date, uploaded) within `from`..`to`, with their entry numbers. */
export async function loadDocumentsForArchive(
  db: Db,
  range: { from: CalendarDate; to: CalendarDate },
  extraDocumentIds: readonly string[] = [],
): Promise<ArchiveDocument[]> {
  const from = toDbDate(range.from);
  const to = toDbDate(range.to);
  const uploadedTo = new Date(toDbDate(addDays(range.to, 1)).getTime() - 1);
  const rows = await db.document.findMany({
    where: {
      ...DOCUMENT_ARCHIVE_SCOPE,
      OR: [
        { txnDate: { gte: from, lte: to } },
        { txnDate: null, uploadedAt: { gte: from, lte: uploadedTo } },
        ...(extraDocumentIds.length ? [{ id: { in: [...extraDocumentIds] } }] : []),
      ],
    },
    select: documentSelect,
    orderBy: [{ txnDate: "asc" }, { uploadedAt: "asc" }],
  });
  return rows.map((row: DocumentRow) => ({
    id: row.id,
    kind: row.kind,
    kindLabel: DOCUMENT_KIND_LABELS[row.kind],
    txnDate: fromDbDateOrNull(row.txnDate),
    amount: row.amount,
    partnerName: row.partner?.name ?? row.partnerName,
    invoiceRegistrationNumber: row.invoiceRegistrationNumber,
    originalName: row.originalName,
    storageKey: row.storageKey,
    sha256: row.sha256,
    mime: row.mime,
    status: row.status,
    statusLabel: DOCUMENT_STATUS_LABELS[row.status] ?? row.status,
    entryNos: row.links
      .map((link) => link.journalEntry?.no)
      .filter((no): no is number => typeof no === "number")
      .sort((a, b) => a - b),
    walletTransactionIds: row.links
      .map((link) => link.walletTransactionId)
      .filter((id): id is string => typeof id === "string"),
  }));
}

/** The reports' source plus the settings, statements and documents the daily backup writes. */
export async function loadBackupSource(db: Db): Promise<BackupSource> {
  const source = await loadReportSource(db, { payrollDetail: true });
  const company = await requireCompanyRow(db);
  const taxRateRules = await db.taxRateRule.findMany({
    orderBy: [{ taxCategoryCode: "asc" }, { effectiveFrom: "asc" }],
  });
  const partners = await db.partner.findMany({ orderBy: { name: "asc" } });
  const wallets = await db.wallet.findMany({ orderBy: { createdAt: "asc" } });
  const transactions = await db.walletTransaction.findMany({
    where: { cancelledAt: null },
    orderBy: [{ walletId: "asc" }, { txnDate: "asc" }, { createdAt: "asc" }],
  });
  const documents = await db.document.findMany({
    where: { discardedAt: null },
    select: { ...documentSelect, staging: true, discardedAt: true },
    orderBy: { uploadedAt: "asc" },
  });
  const dateFields = (row: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value instanceof Date && /On$|Date$/.test(key) ? fromDbDate(value) : value,
      ]),
    );
  const { setupWalletsSkippedAt: _w, setupOpeningSkippedAt: _o, ...companyFields } = company;
  return {
    ...source,
    settings: {
      company: dateFields(companyFields),
      taxRateRules: taxRateRules.map((rule) => ({
        taxCategoryCode: rule.taxCategoryCode,
        effectiveFrom: fromDbDate(rule.effectiveFrom),
        effectiveTo: fromDbDateOrNull(rule.effectiveTo),
        ratePercent: rule.ratePercent,
        deductiblePercent: rule.deductiblePercent,
        enabled: rule.enabled,
      })),
      partners: partners.map((partner) => dateFields(partner)),
      // Stripe account ids and secret names are not part of the backup (06-architecture §5), nor
      // the bank API's tokens and account ID (19-bank-api §2.3).
      wallets: wallets.map(
        ({ bankApiTokens: _tokens, bankApiAccountId: _accountId, ...wallet }) => ({
          ...dateFields(wallet),
          statementNoneThrough: fromDbDateOrNull(wallet.statementNoneThrough),
          bankApiSyncedThrough: fromDbDateOrNull(wallet.bankApiSyncedThrough),
        }),
      ),
    },
    walletTransactions: transactions.map((row): BackupWalletTransaction => ({
      id: row.id,
      walletId: row.walletId,
      txnDate: fromDbDate(row.txnDate),
      amount: row.amount,
      descriptionRaw: row.descriptionRaw,
      counterpartyRaw: row.counterpartyRaw,
      balanceAfter: row.balanceAfter,
      externalId: row.externalId,
      status: row.status,
      journalEntryId: row.journalEntryId,
      ignoredReason: row.ignoredReason,
    })),
    documents: documents.map((row): BackupDocument => ({
      id: row.id,
      kind: row.kind,
      storageKey: row.storageKey,
      sha256: row.sha256,
      mime: row.mime,
      byteSize: row.byteSize,
      uploadedAt: row.uploadedAt,
      // As in `snapshot.json`: nothing of a photo that may still be cancelled (13 §4.2).
      ...(isContentWithheld(row)
        ? {
            originalName: null,
            txnDate: null,
            amount: null,
            partnerId: null,
            partnerName: null,
            invoiceRegistrationNumber: null,
          }
        : {
            originalName: row.originalName,
            txnDate: fromDbDateOrNull(row.txnDate),
            amount: row.amount,
            partnerId: row.partnerId,
            partnerName: row.partner?.name ?? row.partnerName,
            invoiceRegistrationNumber: row.invoiceRegistrationNumber,
          }),
      status: row.status,
      journalEntryIds: row.links
        .map((link) => link.journalEntry?.id)
        .filter((id): id is string => typeof id === "string"),
      walletTransactionIds: row.links
        .map((link) => link.walletTransactionId)
        .filter((id): id is string => typeof id === "string"),
    })),
  };
}
