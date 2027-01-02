import { Text } from "@react-pdf/renderer";
import { ReportDocument } from "@/lib/pdf/document";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";
import { amountText, type PdfReportHeader } from "./common";
import type { landingTables } from "../_lib/fiscal-landing";
import { outlookTitle, type CashPlanViewRow, type CashPlanMode } from "../_lib/cash-plan-view";

export function CashPlanPdf({
  header,
  rows,
  months,
  mode,
  prospects,
  notices,
  landing,
}: {
  header: PdfReportHeader;
  rows: CashPlanViewRow[];
  months: string[];
  mode: CashPlanMode;
  prospects: boolean;
  notices: string[];
  landing: ReturnType<typeof landingTables>;
}) {
  return (
    <ReportDocument
      {...header}
      title={outlookTitle(mode)}
      subtitle={prospects ? "商談中の案件を含む" : undefined}
      orientation="landscape"
    >
      {landing ? (
        <>
          <Text>{landing.title.join("　")}</Text>
          <PdfTable>
            <PdfRow variant="header">
              {landing.columns.map((name, index) => (
                <PdfCell key={name} align={index ? "right" : "left"}>
                  {name}
                </PdfCell>
              ))}
            </PdfRow>
            {landing.rows.map(([label, ...values]) => (
              <PdfRow key={String(label)}>
                <PdfCell>{label}</PdfCell>
                {values.map((value, index) => (
                  <PdfCell key={index} align="right">
                    {typeof value === "bigint" ? amountText(value) : ""}
                  </PdfCell>
                ))}
              </PdfRow>
            ))}
          </PdfTable>
          {landing.notes.map((note) => (
            <Text key={note}>{note}</Text>
          ))}
          {landing.expenses.length ? (
            <PdfTable>
              <PdfRow variant="header">
                <PdfCell>予定に入っていない費用</PdfCell>
                <PdfCell align="right">月平均</PdfCell>
              </PdfRow>
              {landing.expenses.map(([name, average], index) => (
                <PdfRow key={index}>
                  <PdfCell>{name}</PdfCell>
                  <PdfCell align="right">{amountText(average)}</PdfCell>
                </PdfRow>
              ))}
            </PdfTable>
          ) : null}
        </>
      ) : null}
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
