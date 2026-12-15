import { Text } from "@react-pdf/renderer";
import { withDisplayMinus } from "@/lib/format";
import { ReportDocument } from "@/lib/pdf/document";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";
import type { MonthlyView } from "../_lib/monthly-view";
import { amountText, type PdfReportHeader } from "./common";

/** 月次推移 (14-reports §4): A4 landscape, months and 合計 as columns. */
export function MonthlyPdf({ view, header }: { view: MonthlyView; header: PdfReportHeader }) {
  const count = view.labels.length;
  // 12 months and 合計 fit A4 landscape at 7.5pt.
  const width = Math.min(70, Math.floor(640 / count));
  return (
    <ReportDocument
      title="月次推移"
      company={header.company}
      periodLabel={header.periodLabel}
      subtitle={[
        view.statementLabel,
        view.comparisonLabel && `前年同月との${view.comparisonLabel}`,
        header.subtitle,
      ]
        .filter(Boolean)
        .join(" · ")}
      exportedAt={header.exportedAt}
      orientation="landscape"
    >
      <PdfTable style={count > 7 ? { fontSize: 7.5 } : {}}>
        <PdfRow variant="header" fixed>
          <PdfCell flex={1}>科目（円）</PdfCell>
          {view.labels.map((label) => (
            <PdfCell key={label} width={width} align="right">
              {label}
            </PdfCell>
          ))}
        </PdfRow>
        {view.report.rows.map((row) => {
          if (row.kind === "section") {
            return (
              <PdfRow variant="group" key={row.key}>
                <PdfCell flex={1}>{row.label}</PdfCell>
              </PdfRow>
            );
          }
          const variant =
            row.kind === "group"
              ? "group"
              : row.kind === "subtotal" || row.kind === "total"
                ? row.kind
                : "body";
          return (
            <PdfRow key={row.key} variant={variant}>
              <PdfCell flex={1} indent={row.kind === "account" ? 1 : 0}>
                {row.label}
              </PdfCell>
              {row.value.map((value, i) => {
                const compared = view.comparisonValue(row, i);
                return (
                  <PdfCell key={i} width={width} align="right" bold={i === row.value.length - 1}>
                    {amountText(value)}
                    {view.comparisonLabel ? (
                      <Text style={{ color: "#596273", fontSize: count > 7 ? 7 : 8 }}>
                        {"\n"}
                        {typeof compared === "bigint"
                          ? withDisplayMinus(`${compared > 0n ? "+" : ""}${amountText(compared)}`)
                          : (compared ?? "—")}
                      </Text>
                    ) : null}
                  </PdfCell>
                );
              })}
            </PdfRow>
          );
        })}
      </PdfTable>
    </ReportDocument>
  );
}
