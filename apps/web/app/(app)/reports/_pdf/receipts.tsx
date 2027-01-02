import { Text } from "@react-pdf/renderer";
import { ReportDocument } from "@/lib/pdf/document";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";
import type { ReceiptView } from "../_lib/receipts";
import { amountText, type PdfReportHeader } from "./common";

function display(value: string | bigint) {
  return typeof value === "bigint" ? amountText(value) : value;
}

export function ReceiptsPdf({ view, header }: { view: ReceiptView; header: PdfReportHeader }) {
  return (
    <ReportDocument
      title="受け取り方（円）"
      company={header.company}
      periodLabel={header.periodLabel}
      subtitle={view.prior ? "前の同じ期間 " + view.priorLabel : undefined}
      orientation="landscape"
    >
      <PdfTable>
        <PdfRow variant="header" fixed>
          {view.columns.map((label, index) => (
            <PdfCell key={label} flex={index ? 1 : 1.5} align={index ? "right" : "left"}>
              {label}
            </PdfCell>
          ))}
        </PdfRow>
        {view.rows.map((row) => (
          <PdfRow key={row.key} variant={row.total ? "total" : "body"}>
            {row.details.map(({ label, value, note, priorValue }, index) => (
              <PdfCell key={label} flex={index ? 1 : 1.5} align={index ? "right" : "left"}>
                {[
                  display(value),
                  note,
                  label === "手数料" ? row.pendingLabel : "",
                  priorValue === undefined ? "" : "前 " + display(priorValue),
                ]
                  .filter(Boolean)
                  .join("\n")}
              </PdfCell>
            ))}
          </PdfRow>
        ))}
      </PdfTable>
      <Text>{view.check.map(display).join(" ")}</Text>
    </ReportDocument>
  );
}
