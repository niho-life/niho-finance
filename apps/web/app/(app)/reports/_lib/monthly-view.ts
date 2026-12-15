import {
  buildMonthlyBalanceSheet,
  buildMonthlyTrend,
  percentageText,
  type MonthRange,
  type MonthlyRow,
  type ReportPeriod,
  type ReportSource,
} from "@niho-finance/reports";
import type { ReportParams } from "./query";
import { REPORT_TAB_LABELS } from "./tabs";

export const MONTHLY_COMPARISON_LABELS = {
  none: "比較なし",
  difference: "差額",
  rate: "増減率",
} as const;

export function buildMonthlyView(
  source: ReportSource,
  period: ReportPeriod,
  params: Pick<ReportParams, "monthlyStatement" | "monthlyComparison">,
) {
  const isBalanceSheet = params.monthlyStatement === "balance-sheet";
  const options = { compareWithPriorYear: params.monthlyComparison !== "none" };
  const report = isBalanceSheet
    ? buildMonthlyBalanceSheet(source, period, options)
    : buildMonthlyTrend(source, period, options);
  const comparison = report.comparing ? params.monthlyComparison : "none";
  return {
    report,
    statement: params.monthlyStatement,
    statementLabel: REPORT_TAB_LABELS[params.monthlyStatement],
    labels: [...report.columns.map((month) => month.label), ...(isBalanceSheet ? [] : ["合計"])],
    comparison,
    comparisonLabel: comparison === "none" ? null : MONTHLY_COMPARISON_LABELS[comparison],
    comparisonValue(row: MonthlyRow, index: number): bigint | string | null {
      const before = row.prior?.[index];
      const current = row.value[index];
      if (before === null || before === undefined || current === undefined) return null;
      const difference = current - before;
      if (comparison !== "rate") return difference;
      if ((before > 0n && current < 0n) || (before < 0n && current > 0n)) return null;
      const ratio = percentageText(difference, before < 0n ? -before : before);
      if (ratio === null || ratio === "0.0%") return ratio;
      return ratio.startsWith("-") ? `−${ratio.slice(1)}` : `+${ratio}`;
    },
  };
}

export type MonthlyView = ReturnType<typeof buildMonthlyView>;

/** The balance sheet uses month-end snapshots, even for a partial-month request. */
export function monthlyExportBounds(
  statement: ReportParams["monthlyStatement"],
  columns: readonly Pick<MonthRange, "from" | "to">[],
): Pick<MonthRange, "from" | "to"> | null {
  const first = columns[0];
  const last = columns.at(-1);
  return statement === "balance-sheet" && first && last ? { from: first.from, to: last.to } : null;
}
