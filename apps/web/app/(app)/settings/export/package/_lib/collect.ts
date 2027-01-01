import {
  loadFinancialStatementsSource,
  loadFixedAssetLedger,
  loadFixedAssetRegister,
  loadHandoverDocuments,
  exportInvoiceCsv,
  exportExpenseReportCsv,
  loadNihoAppSalesHandover,
  type HandoverDocumentRecord,
  type PrismaClient,
} from "@niho-finance/db";
import { getTaxCategory, type CalendarDate } from "@niho-finance/ledger";
import {
  buildMonthlyTrend,
  csvText,
  encodeCsv,
  HANDOVER_FORMATS,
  handoverDocumentPath,
  handoverEstimateBytes,
  handoverPeriod,
  planHandoverBooks,
  type FinancialStatementsFiscalYear,
  type FinancialStatementsSource,
  type HandoverDocument,
  type HandoverPackageEntry,
  type HandoverPackagePlan,
  type HandoverScreenOutputs,
} from "@niho-finance/reports";
import { createElement } from "react";
import { renderPdf } from "@/lib/pdf/render";
import {
  getDocumentStorage,
  StoredFileNotFoundError,
  StoredFileTooLargeError,
} from "@niho-finance/storage";
import { FinancialStatementsPdf } from "../../../../closing/statements/_pdf/documents";
import { defaultStatementsYear } from "../../../../closing/statements/_lib/query";
import { monthlyCsvRows, trialBalanceCsvRows } from "../../../../reports/_lib/csv-rows";
import { pdfPeriodLabel } from "../../../../reports/_lib/format";
import { buildTrialBalanceView } from "../../../../reports/_lib/trial-balance-view";
import { TrialBalancePdf } from "../../../../reports/_pdf/trial-balance";

/*
 * What goes into 受け渡しパッケージ (14-reports §16.2), gathered with the existing exports: S7's CSV
 * rows and PDFs, #15's statements, #14's fixed asset ledger and S6's index and storage. The screen's
 * direct download and the job (`lib/jobs/handover-package.ts`) build the same plan from here.
 */

/** The book and the documents of one fiscal year. */
export interface PackageBasis {
  source: FinancialStatementsSource;
  year: FinancialStatementsFiscalYear;
  documents: HandoverDocumentRecord[];
  nihoAppSales: Awaited<ReturnType<typeof loadNihoAppSalesHandover>>;
  /** Σ `byteSize` of the year's documents. */
  documentBytes: number;
}

/** `fiscalYearId`, or the default year of 決算書 (17 §2) when it is `null`; `null` without years. */
export async function loadPackageBasis(
  prisma: PrismaClient,
  options: {
    payrollDetail?: boolean;
    fiscalYearId?: string | null;
    fiscalYearNo?: number | null;
    today: CalendarDate;
  },
): Promise<PackageBasis | null> {
  const source = await loadFinancialStatementsSource(prisma, options);
  const years = [...source.fiscalYears].sort((a, b) => a.no - b.no);
  const named =
    typeof options.fiscalYearId === "string"
      ? years.find((year) => year.id === options.fiscalYearId)
      : typeof options.fiscalYearNo === "number"
        ? years.find((year) => year.no === options.fiscalYearNo)
        : undefined;
  const year = named ?? defaultStatementsYear(years, options.today);
  if (!year) return null;
  const range = { from: year.startDate, to: year.endDate };
  const nihoAppSales = await loadNihoAppSalesHandover(prisma, year.id, range);
  const evidenceIds = [...new Set(nihoAppSales.flatMap((record) => record.documentIds))];
  const documents = await loadHandoverDocuments(prisma, range, evidenceIds);
  const documentBytes = documents.reduce((sum, document) => sum + document.byteSize, 0);
  return { source, year, documents, documentBytes, nihoAppSales };
}

export function packageEstimate(basis: PackageBasis, includeDocuments: boolean): number {
  return handoverEstimateBytes({ includeDocuments, documentBytes: basis.documentBytes });
}

const NO_PDF = new Uint8Array();

function screenOutputs(
  basis: PackageBasis,
  options: { render: boolean; createdAt: Date },
): HandoverScreenOutputs {
  const period = handoverPeriod(basis.source, basis.year.id);
  const view = buildTrialBalanceView(basis.source, period);
  const monthly = buildMonthlyTrend(basis.source, period);
  const header = {
    company: basis.source.company.name,
    periodLabel: pdfPeriodLabel(period),
    exportedAt: options.createdAt,
  };
  return {
    trialBalanceCsv: {
      rows: trialBalanceCsvRows(view, null),
      count: view.balanceSheet.length + view.incomeStatement.length,
    },
    trialBalancePdf: async () =>
      options.render ? renderPdf(createElement(TrialBalancePdf, { view, header })) : NO_PDF,
    monthlyCsv: { rows: monthlyCsvRows(monthly), count: monthly.rows.length },
    statementsPdf: async (report) =>
      options.render
        ? renderPdf(
            createElement(FinancialStatementsPdf, { report, exportedAt: options.createdAt }),
          )
        : NO_PDF,
  };
}

/** The generated files (books/, closing/, statements/) and the notes about what is left out. */
export async function packageBooks(
  prisma: PrismaClient,
  basis: PackageBasis,
  options: { render: boolean; createdAt: Date },
): Promise<{ entries: HandoverPackageEntry[]; notes: string[] }> {
  const ledger = await loadFixedAssetLedger(prisma, basis.year.id);
  const books = await planHandoverBooks({
    source: basis.source,
    fiscalYearId: basis.year.id,
    fixedAssets: ledger.rows,
    fixedAssetRegister: await loadFixedAssetRegister(prisma, basis.year.id),
    screens: screenOutputs(basis, options),
  });
  const invoices = await exportInvoiceCsv(prisma, { fiscalYearId: basis.year.id });
  if (invoices.rows)
    books.entries.push({
      path: "books/invoice-lines.csv",
      description: "請求明細",
      format: HANDOVER_FORMATS.utf8Csv,
      ...invoices,
    });
  const expenses = await exportExpenseReportCsv(prisma, basis.year.id);
  if (expenses.rows)
    books.entries.push({
      path: "books/expense-lines.csv",
      description: "立替精算明細",
      format: HANDOVER_FORMATS.utf8Csv,
      ...expenses,
    });
  if (basis.nihoAppSales.length) {
    const paths = new Map(
      basis.documents.map(({ archive }) => [archive.id, handoverDocumentPath(archive)]),
    );
    const safeText = (value: string | null) =>
      value && /^[\s]*[=+\-@\t\r]/u.test(value) ? `'${value}` : value;
    const records = basis.nihoAppSales.map((row) => [
      row.entryDate,
      row.journalNo,
      safeText(row.walletName),
      row.method,
      row.periodFrom,
      row.periodThrough,
      row.state,
      row.date,
      safeText(row.description),
      safeText(row.categoryName),
      row.taxCategoryCode ? getTaxCategory(row.taxCategoryCode)?.name : null,
      BigInt(row.amount),
      row.version,
      row.documentIds.map((id) => paths.get(id) ?? "未収録").join(" / "),
    ]);
    books.entries.push({
      path: "books/niho-sales-details.csv",
      description: "NIHO アプリの売上集計内訳",
      format: HANDOVER_FORMATS.utf8Csv,
      rows: records.length,
      content: encodeCsv(
        csvText([
          [
            "仕訳日",
            "仕訳番号",
            "口座",
            "受取方法",
            "期間開始",
            "期間終了",
            "内訳の状態",
            "取引日",
            "摘要",
            "区分",
            "税区分",
            "金額",
            "版",
            "証憑",
          ],
          ...records,
        ]),
        "utf8",
      ),
    });
  }
  return books;
}

/** The document's file from S6's storage; `null` when it is not there (it stays in the index). */
async function readDocument(storageKey: string): Promise<Uint8Array | null> {
  try {
    return await getDocumentStorage().read(storageKey);
  } catch (error) {
    if (error instanceof StoredFileNotFoundError || error instanceof StoredFileTooLargeError) {
      return null;
    }
    throw error;
  }
}

function packageDocuments(basis: PackageBasis): HandoverDocument[] {
  return basis.documents.map((document) => ({
    index: document.index,
    path: handoverDocumentPath(document.archive),
    mime: document.index.mime,
    byteSize: document.byteSize,
    fetch: () => readDocument(document.index.storageKey),
  }));
}

/** The whole plan, with the PDFs rendered: what the zip is written from. */
export async function buildPackagePlan(
  prisma: PrismaClient,
  basis: PackageBasis,
  options: {
    includeDocuments: boolean;
    createdBy: string;
    createdAt: Date;
    /** Extra README notes (e.g. why the files were left out). */
    notes?: readonly string[];
  },
): Promise<HandoverPackagePlan> {
  const books = await packageBooks(prisma, basis, {
    render: true,
    createdAt: options.createdAt,
  });
  return {
    company: basis.source.company.name,
    fiscalYear: {
      no: basis.year.no,
      startDate: basis.year.startDate,
      endDate: basis.year.endDate,
      status: basis.year.status,
    },
    createdAt: options.createdAt,
    createdBy: options.createdBy,
    includeDocuments: options.includeDocuments,
    entries: books.entries,
    documents: packageDocuments(basis),
    notes: [...books.notes, ...(options.notes ?? [])],
  };
}
