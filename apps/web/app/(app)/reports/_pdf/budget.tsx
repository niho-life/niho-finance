import { formatAmountDisplay, withDisplayMinus } from "@/lib/format";
import { ReportDocument } from "@/lib/pdf/document";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";
import {
  BUDGET_LABELS,
  budgetCellValues,
  budgetRows,
  type BudgetReport,
} from "../_lib/budget-view";
import type { PdfReportHeader } from "./common";

export function BudgetPdf({
  report,
  monthly,
  header,
}: {
  report: BudgetReport;
  monthly: boolean;
  header: PdfReportHeader;
}) {
  const labels = monthly ? report.columns.map(({ label }) => label) : BUDGET_LABELS;
  const width = monthly ? Math.min(90, Math.floor(660 / labels.length)) : 88;
  return (
    <ReportDocument
      title={monthly ? "予実（月ごと）" : "予実（累計）"}
      company={header.company}
      periodLabel={header.periodLabel}
      subtitle={header.subtitle}
      orientation={monthly ? "landscape" : "portrait"}
    >
      {monthly ? (
        <PdfTable>
          <PdfRow>
            <PdfCell flex={1}>各月は予算・実績・差額・予算比の順です。</PdfCell>
          </PdfRow>
        </PdfTable>
      ) : null}
      <PdfTable style={monthly ? { fontSize: 7.5 } : {}}>
        <PdfRow variant="header" fixed>
          <PdfCell flex={1}>科目（円）</PdfCell>
          {labels.map((label) => (
            <PdfCell key={label} width={width} align="right">
              {label}
            </PdfCell>
          ))}
        </PdfRow>
        {budgetRows(report).map((row) => {
          const format = (value: bigint | string | null) =>
            typeof value === "bigint" ? formatAmountDisplay(value) : withDisplayMinus(value ?? "—");
          const cells = monthly
            ? row.cells.map((cell) => budgetCellValues(cell).map(format).join("\n"))
            : budgetCellValues(row.total).map(format);
          return (
            <PdfRow key={row.key} variant={row.emphasis ? "subtotal" : "body"}>
              <PdfCell flex={1}>{row.marker ? `${row.label}\n${row.marker}` : row.label}</PdfCell>
              {cells.map((value, index) => (
                <PdfCell key={labels[index]} width={width} align="right">
                  {value}
                </PdfCell>
              ))}
            </PdfRow>
          );
        })}
      </PdfTable>
    </ReportDocument>
  );
}
