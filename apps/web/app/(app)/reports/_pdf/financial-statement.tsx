import { Text } from "@react-pdf/renderer";
import { ReportDocument } from "@/lib/pdf/document";
import { pdfStyles } from "@/lib/pdf/styles";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";
import type { FinancialStatementView } from "../_lib/financial-statement-view";
import { amountText, type PdfReportHeader } from "./common";

const VALUE_WIDTH = 85;

export function FinancialStatementPdf({
  view,
  header,
}: {
  view: FinancialStatementView;
  header: PdfReportHeader;
}) {
  return (
    <ReportDocument
      title={view.title}
      company={header.company}
      periodLabel={view.range}
      subtitle={[...view.filters, view.comparisonRange].filter(Boolean).join(" · ")}
      exportedAt={header.exportedAt}
      orientation={view.columns.length > 2 ? "landscape" : "portrait"}
    >
      {view.warnings.map((warning) => (
        <Text key={warning} style={pdfStyles.note}>
          {warning}
        </Text>
      ))}
      <PdfTable>
        <PdfRow variant="header" fixed>
          <PdfCell flex={1}>科目</PdfCell>
          {view.columns.map((label) => (
            <PdfCell key={label} align="right" width={VALUE_WIDTH}>
              {label}
            </PdfCell>
          ))}
        </PdfRow>
        {view.rows.map(({ line, values }) => (
          <PdfRow
            key={line.key}
            variant={
              line.kind === "section"
                ? "group"
                : line.kind === "total" || line.kind === "subtotal"
                  ? line.kind
                  : undefined
            }
          >
            <PdfCell flex={1} indent={line.level} bold={line.kind === "group"}>
              {line.label}
            </PdfCell>
            {values.map((value, index) => (
              <PdfCell key={view.columns[index]} align="right" width={VALUE_WIDTH}>
                {typeof value === "bigint" ? amountText(value) : (value ?? "—")}
              </PdfCell>
            ))}
          </PdfRow>
        ))}
      </PdfTable>
    </ReportDocument>
  );
}
