import {
  buildTrialBalanceComparison,
  partnerFilterLabel,
  percentageText,
  slashDate,
  slashPeriod,
  tagFilterLabel,
  type ReportPeriod,
  type ReportSource,
} from "@niho-finance/reports";
import { alignComparisonLines } from "./comparison-lines";
import { segmentName } from "./format";
import type { ReportParams } from "./query";
import { REPORT_TAB_LABELS, type StatementTab } from "./tabs";
import { trialBalanceView, type TrialBalanceLine } from "./trial-balance-view";

export const COMPARISON_LABELS = {
  none: "比較なし",
  prior: "前年同期",
  "previous-end": "前期末",
} as const;

export const ADJUSTMENT_LABELS = {
  include: "決算整理を含む",
  exclude: "決算整理を除く",
  only: "決算整理だけ",
} as const;

export type StatementOptions = Pick<
  ReportParams,
  "partner" | "tag" | "adjustments" | "statementComparison" | "statementUnit"
>;

type StatementCell = bigint | string | null;

export interface FinancialStatementView {
  title: string;
  range: string;
  filters: string[];
  comparisonRange: string | null;
  columns: string[];
  rows: { line: TrialBalanceLine; values: StatementCell[] }[];
  warnings: string[];
  empty: boolean;
}

/** Keep each comparative-only account in its own section, beside the shared rows. */
function mergeLines(
  current: readonly TrialBalanceLine[],
  previous: readonly TrialBalanceLine[],
): TrialBalanceLine[] {
  const currentKeys = new Set(current.map((line) => line.key));
  const before = new Map<string | null, TrialBalanceLine[]>();
  let anchor: string | null = null;
  for (const line of previous) {
    if (currentKeys.has(line.key)) {
      anchor = line.key;
      continue;
    }
    const run = before.get(anchor) ?? [];
    run.push(line);
    before.set(anchor, run);
  }
  return [
    ...(before.get(null) ?? []),
    ...current.flatMap((line) => [line, ...(before.get(line.key) ?? [])]),
  ];
}

export function buildFinancialStatementView(
  tab: StatementTab,
  source: ReportSource,
  period: ReportPeriod,
  options: StatementOptions,
): FinancialStatementView {
  const income = tab === "income-statement";
  const selected = income ? period : { ...period, segmentId: null };
  const supportedComparison = income ? "prior" : "previous-end";
  const comparisonMode =
    options.statementComparison === supportedComparison ? supportedComparison : "none";
  const adjustments = options.adjustments ?? "include";
  const filters = {
    partnerId: income ? options.partner : null,
    tagId: income ? options.tag : null,
    adjustments,
  };
  const comparisonReports = buildTrialBalanceComparison(source, selected, comparisonMode, filters);
  const current = trialBalanceView(comparisonReports.current);
  const previous = comparisonReports.previous && trialBalanceView(comparisonReports.previous);
  const comparison = previous?.report.period;

  const key = income ? "incomeStatement" : "balanceSheet";
  const byKey = (lines: readonly TrialBalanceLine[]) =>
    new Map(lines.map((line) => [line.key, line]));
  const currentLines = previous ? alignComparisonLines(current[key], previous[key]) : current[key];
  const previousLines = previous ? alignComparisonLines(previous[key], current[key]) : [];
  const currentRows = byKey(currentLines);
  const previousRows = byKey(previousLines);
  const denominator = income
    ? (currentRows.get("group:sales")?.period ?? 0n)
    : current.report.balanceSheet.totals.assets.balance;
  const divisor = options.statementUnit === "thousand" ? 1_000n : 1n;
  const unit = divisor === 1n ? "円" : "千円";
  const columns = [`${income ? "当期" : "残高"}（${unit}）`];
  if (comparison) {
    columns.push(`${COMPARISON_LABELS[comparisonMode]}（${unit}）`, `増減（${unit}）`, "増減率");
  }
  if (!comparison) columns.push("構成比");
  const amount = (row: TrialBalanceLine | undefined) => (income ? row?.period : row?.balance) ?? 0n;
  const rows = mergeLines(currentLines, previousLines).map((line) => {
    if (line.kind === "section") return { line, values: [] };
    const value = amount(currentRows.get(line.key));
    const values: StatementCell[] = [value / divisor];
    if (comparison) {
      const prior = amount(previousRows.get(line.key));
      const diff = value - prior;
      values.push(
        prior / divisor,
        diff / divisor,
        percentageText(diff, prior < 0n ? -prior : prior),
      );
    } else {
      values.push(percentageText(value, denominator));
    }
    return { line, values };
  });
  const range = (p: ReportPeriod) =>
    income ? slashPeriod(p.from, p.to) : `${slashDate(p.to)} 時点`;
  return {
    title: REPORT_TAB_LABELS[tab],
    range: range(selected),
    filters: [
      selected.segmentId && `セグメント: ${segmentName(source.segments, selected.segmentId)}`,
      filters.partnerId && `取引先: ${partnerFilterLabel(source, filters.partnerId).label}`,
      filters.tagId && `タグ: ${tagFilterLabel(source, filters.tagId).label}`,
      ADJUSTMENT_LABELS[adjustments],
    ].filter((label): label is string => Boolean(label)),
    comparisonRange: comparison
      ? `${COMPARISON_LABELS[comparisonMode]}: ${range(comparison)}`
      : null,
    columns,
    rows,
    warnings: [
      ...new Set([...current.report.check.messages, ...(previous?.report.check.messages ?? [])]),
    ],
    empty: current.report.empty && (!previous || previous.report.empty),
  };
}
