import type { CsvCell } from "@niho-finance/reports";
import { ReportDocument } from "@/lib/pdf/document";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";
import { amountText, type PdfReportHeader } from "./common";

export function LedgerViewPdf({
  title,
  header,
  rows,
  numeric,
  totals = [],
}: {
  title: string;
  header: PdfReportHeader;
  rows: readonly (readonly CsvCell[])[];
  numeric: readonly number[];
  totals?: readonly number[];
}) {
  return (
    <ReportDocument
      title={title}
      company={header.company}
      periodLabel={header.periodLabel}
      subtitle={header.subtitle}
      exportedAt={header.exportedAt}
      orientation="landscape"
    >
      <PdfTable>
        {rows.map((row, index) => (
          <PdfRow
            key={index}
            fixed={index === 0}
            variant={index === 0 ? "header" : totals.includes(index) ? "total" : "body"}
          >
            {row.map((cell, col) => (
              <PdfCell
                key={col}
                align={numeric.includes(col) ? "right" : "left"}
                flex={numeric.includes(col) ? 1 : 1.4}
              >
                {typeof cell === "bigint" ? amountText(cell) : String(cell ?? "")}
              </PdfCell>
            ))}
          </PdfRow>
        ))}
      </PdfTable>
    </ReportDocument>
  );
}
