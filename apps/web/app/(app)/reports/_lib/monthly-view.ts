import {
  buildMonthlyBalanceSheet,
  buildMonthlyTrend,
  percentageText,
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
    labels: [...report.columns.map((month) => month.label), isBalanceSheet ? "最終月末" : "合計"],
    comparison,
    comparisonLabel: comparison === "none" ? null : MONTHLY_COMPARISON_LABELS[comparison],
    comparisonValue(row: MonthlyRow, index: number): bigint | string | null {
      const before = row.prior?.[index];
      const current = row.value[index];
      if (before === null || before === undefined || current === undefined) return null;
      const difference = current - before;
      return comparison === "rate"
        ? percentageText(difference, before < 0n ? -before : before)
        : difference;
    },
  };
}

export type MonthlyView = ReturnType<typeof buildMonthlyView>;
