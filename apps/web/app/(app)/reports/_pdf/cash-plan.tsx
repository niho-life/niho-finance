import { Text } from "@react-pdf/renderer";
import { ReportDocument } from "@/lib/pdf/document";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";
import { amountText, type PdfReportHeader } from "./common";
import { outlookTitle, type CashPlanViewRow, type CashPlanMode } from "../_lib/cash-plan-view";

export function CashPlanPdf({
  header,
  rows,
  months,
  mode,
  prospects,
  notices,
}: {
  header: PdfReportHeader;
  rows: CashPlanViewRow[];
  months: string[];
  mode: CashPlanMode;
  prospects: boolean;
  notices: string[];
}) {
  return (
    <ReportDocument
      {...header}
      title={outlookTitle(mode)}
      subtitle={prospects ? "商談中の案件を含む" : undefined}
      orientation="landscape"
    >
      <PdfTable>
        <PdfRow variant="header" fixed>
          <PdfCell width={142}>項目（円）</PdfCell>
          {months.map((month) => (
            <PdfCell key={month} align="right">
              {month}
            </PdfCell>
          ))}
        </PdfRow>
        {rows.map((row) => (
          <PdfRow key={row.key} variant={row.group ? "group" : row.detail ? "body" : "subtotal"}>
            <PdfCell width={142}>{row.label}</PdfCell>
            {row.values.map((value, i) => (
              <PdfCell key={i} align="right">
                {amountText(value)}
              </PdfCell>
            ))}
          </PdfRow>
        ))}
      </PdfTable>
      {notices.map((text) => (
        <Text key={text} style={{ marginTop: 6 }}>
          {text}
        </Text>
      ))}
    </ReportDocument>
  );
}
