import {
  CASHFLOW_CATEGORY_LABELS,
  cashflowMonthLabel,
  type MonthlyCashflow,
} from "@niho-finance/reports";
import { ReportDocument } from "@/lib/pdf/document";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";
import { amountText, type PdfReportHeader } from "./common";

export function MonthlyCashflowPdf({
  report,
  header,
}: {
  report: MonthlyCashflow;
  header: PdfReportHeader;
}) {
  return (
    <ReportDocument
      title="資金繰り"
      company={header.company}
      periodLabel={header.periodLabel}
      subtitle="実績と予定"
      exportedAt={header.exportedAt}
      orientation="landscape"
    >
      <PdfTable>
        <PdfRow variant="header" fixed>
          <PdfCell flex={1}>項目（円）</PdfCell>
          <PdfCell width={52}>区分</PdfCell>
          {report.columns.map((column) => (
            <PdfCell key={`${column.key}:${column.kind}`} width={83} align="right">
              {cashflowMonthLabel(column)}
            </PdfCell>
          ))}
        </PdfRow>
        {report.rows.map((row) => (
          <PdfRow key={row.key} variant={row.category ? "body" : "subtotal"}>
            <PdfCell flex={1} indent={row.category ? 1 : 0}>
              {row.label}
            </PdfCell>
            <PdfCell width={52}>
              {row.category ? CASHFLOW_CATEGORY_LABELS[row.category] : ""}
            </PdfCell>
            {row.values.map((value, index) => (
              <PdfCell key={index} width={83} align="right">
                {amountText(value)}
              </PdfCell>
            ))}
          </PdfRow>
        ))}
      </PdfTable>
    </ReportDocument>
  );
}
