import { payrollVisibility, customerVisibility } from "@/lib/authz";
import {
  getPrismaClient,
  getSetupProgress,
  CASH_PLAN_TRANSFER_COLUMNS,
  cashPlanTransferRows,
  loadCashPlan,
  loadFrozenBudget,
  loadSegmentAllocation,
  loadCashflowInputs,
  loadReportSource,
  loadWalletStatus,
  recordExport,
  todayInJapan,
} from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import {
  breakdownCsvRows,
  buildBreakdown,
  buildBudgetComparison,
  buildCashflowForecast,
  buildCashReport,
  buildCashbook,
  buildSubsidiaryLedger,
  chooseCashbookWallet,
  SUBSIDIARY_AXIS_LABELS,
  slashDate,
  buildGeneralLedger,
  buildAllocatedSegmentReport,
  CASHFLOW_DAYS,
  cashflowCsvRows,
  monthlyCashflowCsvRows,
  csvText,
  CSV_CONTENT_TYPES,
  encodeCsv,
  forecastStartDate,
  journalCsvRows,
  journalEntries,
  ledgerCsvRows,
  reportFileName,
  resolveReportPeriod,
  slashPeriod,
  type CashflowInputs,
  type CsvCell,
  type ReportPeriod,
  type ReportSource,
} from "@niho-finance/reports";
import { redirect } from "next/navigation";
import { createElement, type ReactElement } from "react";

import { actor } from "@/lib/actor";
import { csvResponse, pdfResponse } from "@/lib/pdf/download";
import { renderPdf } from "@/lib/pdf/render";
import { BudgetPdf } from "../_pdf/budget";
import { ReceiptsPdf } from "../_pdf/receipts";
import { loadReceipts } from "./receipts";
import { CashPdf } from "../_pdf/cash";
import { CashflowPdf } from "../_pdf/cashflow";
import { BreakdownPdf } from "../_pdf/breakdown";
import type { PdfReportHeader } from "../_pdf/common";
import { JournalPdf } from "../_pdf/journal";
import { LedgerViewPdf } from "../_pdf/ledger-view";
import { LedgerPdf } from "../_pdf/ledger";
import { MonthlyCashflowPdf } from "../_pdf/monthly-cashflow";
import { MonthlyPdf } from "../_pdf/monthly";
import { SegmentsPdf } from "../_pdf/segments";
import { FinancialStatementPdf } from "../_pdf/financial-statement";
import { TrialBalancePdf } from "../_pdf/trial-balance";
import { landingTables } from "./fiscal-landing";
import { budgetCsvRows } from "./budget-view";
import { loadCompanyFeatures } from "@/lib/data";
import { CashPlanPdf } from "../_pdf/cash-plan";
import { cashPlanViewRows, outlookNotices, type CashPlanMode, type Plan } from "./cash-plan-view";
import { cashflowPeriodLabel } from "./cashflow-text";
import {
  receiptsCsvRows,
  cashCsvRows,
  monthlyViewCsvRows,
  segmentsCsvRows,
  trialBalanceCsvRows,
} from "./csv-rows";
import { pdfPeriodLabel, segmentName } from "./format";
import { loadCashflowReport } from "./load-cashflow-report";
import { buildMonthlyView, monthlyExportBounds } from "./monthly-view";
import { journalFilterLabels } from "./journal-query";
import {
  ledgerSplitLabels,
  parseReportParams,
  searchParamsRecord,
  type ReportParams,
} from "./query";
import { isExportFormat, isReportTab, type ExportFormat, type ReportTab } from "./tabs";
import { ADJUSTMENT_LABELS, buildFinancialStatementView } from "./financial-statement-view";
import { buildTrialBalanceView } from "./trial-balance-view";

/** What a tab writes: CSV rows and the PDF document of the same report. */
interface ReportOutput {
  /** The `<report>` part of the file name (ASCII). */
  name: string;
  csv: () => CsvCell[][];
  pdf?: (header: PdfReportHeader) => ReactElement;
  /**
   * Dates of its own instead of the URL's period (資金繰り: the start and 90 days later, 21 §6):
   * the file name, the PDF header and the audit log use them, without a fiscal year or segment.
   */
  range?: { from: CalendarDate; to: CalendarDate; label: string; fiscalYearNo?: number };
  /**
   * The segment the output is narrowed to, when it differs from the URL's (集計's segment axis
   * ignores the switch): the PDF header and the audit log use it.
   */
  segmentId?: string | null;
}

/** 「セグメント: ① プラットフォーム · 取引先: 架空クラウド株式会社」 */
function filterSubtitle(parts: readonly (string | null | undefined | false)[]): string | undefined {
  const shown = parts.filter((part): part is string => Boolean(part));
  return shown.length > 0 ? shown.join(" · ") : undefined;
}

function notFound(message: string): Response {
  return new Response(message, {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

function monthlyOutput(
  source: ReportSource,
  period: ReportPeriod,
  params: ReportParams,
): ReportOutput | null {
  const view = buildMonthlyView(source, period, params);
  if (view.report.empty) return null;
  const bounds = monthlyExportBounds(view.statement, view.report.columns);
  return {
    ...(bounds
      ? {
          range: {
            ...bounds,
            label: pdfPeriodLabel({ ...period, ...bounds, segmentId: null }),
            fiscalYearNo: period.fiscalYear.no,
          },
        }
      : {}),
    name: view.statement === "balance-sheet" ? "monthly-balance-sheet" : "monthly",
    csv: () => monthlyViewCsvRows(view),
    pdf: (header) =>
      createElement(MonthlyPdf, {
        view,
        header: view.statement === "balance-sheet" ? { ...header, subtitle: undefined } : header,
      }),
    segmentId: view.report.period.segmentId,
  };
}

export function cashPlanOutput(plan: Plan, mode: CashPlanMode, prospects: boolean): ReportOutput {
  const rows = cashPlanViewRows(plan.view, mode, false, plan.overlaps);
  const months = plan.view.columns.map((month) => month.label);
  const landing = landingTables(plan.landing, plan.hasProspects);
  const notices = outlookNotices(plan, false).map((notice) => notice.text);
  if (plan.insuranceSettingsMissing)
    notices.unshift("給与と採用時の会社負担保険料は、給与の設定が済むまで含みません");
  return {
    name: `cash-plan-${mode}`,
    csv: () => [
      ["収支の見込み", mode === "cash" ? "資金" : "損益"],
      ...(prospects ? [["商談中の案件を含む"]] : []),
      ...(landing
        ? [
            landing.title,
            landing.columns,
            ...landing.rows,
            ...(landing.note ? [[landing.note]] : []),
            ...(landing.expenses.length
              ? [["予定に入っていない費用", "月平均"], ...landing.expenses.map((row) => [...row])]
              : []),
          ]
        : []),
      ["項目（円）", ...months],
      ...rows.map((row) => [row.label, ...row.values]),
      ...notices.map((text) => [text]),
      // Last, with nothing after it: the plan can be pasted back from here.
      [],
      [...CASH_PLAN_TRANSFER_COLUMNS],
      ...cashPlanTransferRows(plan),
    ],
    pdf: (header) =>
      createElement(CashPlanPdf, { header, rows, months, mode, prospects, notices, landing }),
    range: { from: plan.start, to: plan.end, label: slashPeriod(plan.start, plan.end) },
  };
}

async function outputOf(
  tab: ReportTab,
  source: ReportSource,
  period: ReportPeriod,
  params: ReportParams,
  loadStatus: () => ReturnType<typeof loadWalletStatus>,
  receiptView: Awaited<ReturnType<typeof loadReceipts>> | null,
  today: CalendarDate,
  loadCashflow: (start: CalendarDate, days: number) => Promise<CashflowInputs>,
  loadPlan: () => ReturnType<typeof loadCashPlan>,
  loadBudget: () => ReturnType<typeof loadFrozenBudget>,
  loadAllocation: () => ReturnType<typeof loadSegmentAllocation>,
): Promise<ReportOutput | null> {
  const segment = period.segmentId ? segmentName(source.segments, period.segmentId) : null;
  switch (tab) {
    case "aging":
      return null;
    case "balance-sheet":
    case "income-statement": {
      if (params.statementDisplay === "monthly") {
        return monthlyOutput(source, period, { ...params, monthlyStatement: tab });
      }
      const view = buildFinancialStatementView(tab, source, period, params);
      if (view.empty) return null;
      return {
        name: tab,
        csv: () => [
          [view.title, view.range],
          view.filters,
          ...(view.comparisonRange ? [[view.comparisonRange]] : []),
          ["科目", ...view.columns],
          ...view.rows.map(({ line, values }) => [
            line.parentLabel ? `${line.parentLabel} / ${line.label}` : line.label,
            ...values.map((value) => value ?? "—"),
          ]),
        ],
        pdf: (header) => createElement(FinancialStatementPdf, { view, header }),
        ...(tab === "balance-sheet" ? { segmentId: null } : {}),
      };
    }
    case "trial-balance": {
      const view = buildTrialBalanceView(source, period);
      if (view.report.empty) return null;
      return {
        name: tab,
        csv: () => trialBalanceCsvRows(view, segment),
        pdf: (header) => createElement(TrialBalancePdf, { view, header }),
      };
    }
    case "monthly":
      return monthlyOutput(source, period, params);
    case "segments": {
      const fixed = params.segmentAllocation === "fixed" ? await loadAllocation() : null;
      const report = buildAllocatedSegmentReport(source, period, params.segmentAllocation, fixed);
      if (report.empty) return null;
      return {
        name: tab,
        csv: () => segmentsCsvRows(report),
        pdf: (header) => createElement(SegmentsPdf, { report, header }),
      };
    }
    case "breakdown": {
      const report = buildBreakdown(source, period, {
        ...params.breakdown,
        partnerId: params.partner,
        tagId: params.tag,
      });
      if (report.empty) return null;
      const subtitle = filterSubtitle([
        report.segmentId && `セグメント: ${segmentName(source.segments, report.segmentId)}`,
        report.partnerFilter && `${report.partnerFilter.name}: ${report.partnerFilter.label}`,
        report.tagFilter && `${report.tagFilter.name}: ${report.tagFilter.label}`,
      ]);
      return {
        name: `breakdown-${report.axis}-${report.side}`,
        csv: () => breakdownCsvRows(report),
        pdf: (header) => createElement(BreakdownPdf, { report, header: { ...header, subtitle } }),
        segmentId: report.segmentId,
      };
    }
    case "receipts": {
      if (!receiptView?.rows.length) return null;
      const view = receiptView;
      return {
        name: tab,
        segmentId: null,
        csv: () => receiptsCsvRows(view),
        pdf: (header) => createElement(ReceiptsPdf, { view, header }),
      };
    }
    case "cash": {
      const report = buildCashReport(source, period, await loadStatus());
      if (report.empty) return null;
      return {
        name: tab,
        csv: () => cashCsvRows(report),
        pdf: (header) => createElement(CashPdf, { report, header }),
      };
    }
    case "cashflow": {
      if (params.budget) {
        const budget = buildBudgetComparison(
          source,
          period,
          await loadBudget(),
          await payrollVisibility(),
        );
        if (!budget.hasBudget) return null;
        const monthly = params.budgetMonthly;
        return {
          name: monthly ? "budget-monthly" : "budget",
          csv: () => budgetCsvRows(budget, monthly),
          pdf: (header) => createElement(BudgetPdf, { report: budget, monthly, header }),
        };
      }
      if (params.cashPlan) {
        return cashPlanOutput(await loadPlan(), params.cashPlanMode, params.prospects);
      }
      // Always the start (today) and 90 days; written even without rows (the start row).
      const start = forecastStartDate(source.fiscalYears, today);
      if (params.monthlyCashflow) {
        const { monthly } = await loadCashflowReport(source, start, loadCashflow);
        const from = monthly.columns.at(0)?.from ?? start;
        const to = monthly.columns.at(-1)?.to ?? start;
        return {
          name: "monthly-cashflow",
          csv: () => monthlyCashflowCsvRows(monthly),
          pdf: (header) => createElement(MonthlyCashflowPdf, { report: monthly, header }),
          range: { from, to, label: slashPeriod(from, to) },
        };
      }
      const forecast = buildCashflowForecast(source, await loadCashflow(start, CASHFLOW_DAYS), {
        start,
        days: CASHFLOW_DAYS,
      });
      return {
        name: tab,
        csv: () => cashflowCsvRows(forecast),
        pdf: (header) => createElement(CashflowPdf, { forecast, header }),
        range: { from: forecast.start, to: forecast.end, label: cashflowPeriodLabel(forecast) },
      };
    }
    case "journal": {
      const entries = journalEntries(source, period, params.status, params.journal);
      if (entries.length === 0) return null;
      return {
        name: tab,
        csv: () => {
          const labels = journalFilterLabels(source, params.journal);
          return [
            ...(labels.length
              ? [
                  ["期間", slashPeriod(period.from, period.to)],
                  ["絞り込み", ...labels],
                ]
              : []),
            ...journalCsvRows(entries, Boolean(params.journal.review)),
          ];
        },
        pdf: (header) =>
          createElement(JournalPdf, {
            entries,
            header: {
              ...header,
              subtitle: filterSubtitle([
                header.subtitle,
                ...journalFilterLabels(source, params.journal),
              ]),
            },
          }),
      };
    }
    case "ledger": {
      if (params.ledgerView === "cash") {
        const wallet = chooseCashbookWallet(source, params.wallet);
        if (!wallet) return null;
        const cashbook = buildCashbook(source, { ...period, segmentId: null }, wallet);
        const rows: CsvCell[][] = [
          ["日付", "摘要", "相手科目", "取引先", "入金", "出金", "残高", "証憑"],
          [
            slashDate(period.from),
            period.preset === "month" || period.preset === "last-month" ? "前月繰越" : "開始残高",
            "",
            "",
            "",
            "",
            cashbook.opening,
            "",
          ],
          ...cashbook.rows.map((row) => [
            slashDate(row.entryDate),
            row.description,
            row.counterpart,
            row.partnerName ?? "",
            row.debit || "",
            row.credit || "",
            row.balance,
            row.evidence,
          ]),
          [
            slashDate(period.to),
            period.preset === "month" || period.preset === "last-month" ? "次月繰越" : "終了残高",
            "",
            "",
            "",
            "",
            cashbook.closing,
            "",
          ],
        ];
        return {
          name: "cashbook",
          segmentId: null,
          csv: () => [["口座", wallet.name], ...rows],
          pdf: (header) =>
            createElement(LedgerViewPdf, {
              title: "出納帳",
              header: { ...header, subtitle: wallet.name },
              rows,
              numeric: [4, 5, 6],
              totals: [1, rows.length - 1],
            }),
        };
      }
      if (params.ledgerView === "aux") {
        if (!params.account) return null;
        const report = buildSubsidiaryLedger(
          source,
          period,
          { accountId: params.account },
          params.subsidiaryAxis,
        );
        if (!report.rows.length) return null;
        const rows: CsvCell[][] = [
          [SUBSIDIARY_AXIS_LABELS[report.axis], "繰越", "借方", "貸方", "期末残高"],
          ...report.rows.map((row) => [row.name, row.opening, row.debit, row.credit, row.closing]),
        ];
        const subject = `${report.account.code} ${report.account.name}`;
        return {
          name: "subsidiary-ledger",
          csv: () => [["科目", subject], ...rows],
          pdf: (header) =>
            createElement(LedgerViewPdf, {
              title: "補助元帳",
              header: { ...header, subtitle: filterSubtitle([header.subtitle, subject]) },
              rows,
              numeric: [1, 2, 3, 4],
            }),
        };
      }

      if (!params.account) return null;
      const report = buildGeneralLedger(source, period, {
        accountId: params.account,
        subAccountId: params.sub,
        partnerId: params.partner,
        tagId: params.tag,
        exactTagIds: params.exactTagIds,
        segmentMissing: params.segmentMissing,
        adjustments: params.adjustments ?? undefined,
      });
      if (report.empty) return null;
      const subject = filterSubtitle([
        `${report.account.code} ${report.account.name}${report.subAccount ? ` / ${report.subAccount.name}` : ""}`,
        params.adjustments && ADJUSTMENT_LABELS[params.adjustments],
        ...ledgerSplitLabels(source, params).map(({ name, label }) => `${name} ${label}`),
        report.partnerFilter && `${report.partnerFilter.name}: ${report.partnerFilter.label}`,
        report.tagFilter && `${report.tagFilter.name}: ${report.tagFilter.label}`,
      ]);
      return {
        name: `ledger-${report.account.code}`,
        csv: () => {
          const labels = ledgerSplitLabels(source, params);
          return [
            ...(labels.length
              ? [["絞り込み", ...labels.map(({ name, label }) => `${name} ${label}`)]]
              : []),
            ...ledgerCsvRows(report),
          ];
        },
        pdf: (header) =>
          createElement(LedgerPdf, {
            report,
            header: { ...header, subtitle: [subject, header.subtitle].filter(Boolean).join(" · ") },
          }),
      };
    }
  }
}

/**
 * `GET /reports/export?report=…&format=csv|pdf&…` (14-reports §2): the tab as shown, as a
 * download. Every download is written to the audit log (`export.download`).
 */
export async function exportReport(request: Request): Promise<Response> {
  const prisma = getPrismaClient();
  if (!(await getSetupProgress(prisma)).ready) redirect("/setup");

  const url = new URL(request.url);
  const tab = url.searchParams.get("report");
  const format = url.searchParams.get("format");
  if (!isReportTab(tab) || !isExportFormat(format)) {
    return notFound("書き出す帳簿が見つかりません。会計帳簿の「CSV」「PDF」から書き出します。");
  }

  const visibility = await payrollVisibility();
  const source = await loadReportSource(prisma, {
    ...visibility,
    evidence: tab === "journal" || (tab === "ledger" && url.searchParams.get("view") === "cash"),
    evidenceCandidates: tab === "journal" && url.searchParams.get("review") === "missing",
  });
  const params = parseReportParams(searchParamsRecord(url.searchParams), source);
  const customers = params.cashPlan && (await loadCompanyFeatures()).customers;
  params.prospects = customers && params.prospects;
  const today = todayInJapan();
  const resolved = resolveReportPeriod(params.query, source.fiscalYears, today);
  if (!resolved) redirect("/settings/fiscal-years");
  const receiptView =
    tab === "receipts"
      ? await loadReceipts(prisma, source, resolved, today, params.statementComparison === "prior")
      : null;
  const period = receiptView?.current ?? resolved;

  const output = await outputOf(
    tab,
    source,
    period,
    params,
    () => loadWalletStatus(prisma, { through: period.to }),
    receiptView,
    today,
    (start, days) => loadCashflowInputs(prisma, { start, days }),
    async () =>
      loadCashPlan(prisma, today, source, 12, {
        ...visibility,
        ...(await customerVisibility(customers)),
        prospects: params.prospects,
      }),
    () => loadFrozenBudget(prisma, period.fiscalYear.id),
    () => loadSegmentAllocation(prisma, period.fiscalYear.id),
  );
  if (!output || (format === "pdf" && !output.pdf)) {
    return notFound("この条件では書き出す行がありません。会計帳簿で条件を確かめてください。");
  }

  const response = await respond(output, format, source, period, tab);
  const { range } = output;
  await recordExport(
    prisma,
    {
      kind: tab,
      format,
      fiscalYearNo: range ? (range.fiscalYearNo ?? null) : period.fiscalYear.no,
      from: range ? range.from : period.from,
      to: range ? range.to : period.to,
      segment: range ? null : output.segmentId !== undefined ? output.segmentId : period.segmentId,
      encoding: format === "csv" ? "utf8" : null,
    },
    { actor: await actor() },
  );
  return response;
}

async function respond(
  output: ReportOutput,
  format: ExportFormat,
  source: ReportSource,
  period: ReportPeriod,
  tab: ReportTab,
): Promise<Response> {
  const { range } = output;
  const fileName = reportFileName(
    output.name,
    range ? range.from : period.from,
    range ? range.to : period.to,
    format,
  );
  if (format === "csv") {
    return csvResponse(encodeCsv(csvText(output.csv()), "utf8"), fileName, CSV_CONTENT_TYPES.utf8);
  }
  const segment =
    period.segmentId && !range ? segmentName(source.segments, period.segmentId) : null;
  const header: PdfReportHeader = {
    company: source.company.name,
    periodLabel: range ? range.label : pdfPeriodLabel(period),
    subtitle:
      segment && tab !== "segments" && tab !== "cash" ? `セグメント: ${segment}` : undefined,
  };
  if (!output.pdf) return notFound("この画面からはCSVを書き出せます。");
  const bytes = await renderPdf(output.pdf(header));
  return pdfResponse(bytes, fileName);
}
