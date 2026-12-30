import { formatYen } from "@niho-finance/ledger";
import type { CsvCell } from "@niho-finance/reports";
import { ReportDocument } from "@/lib/pdf/document";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";

const LEDGER_WIDTHS = [70, 38, 74, 50, 52, 62, 36, 50, 50, 50, 50, 50, 56, 50, 42, 35];
const SCHEDULE_WIDTHS = [250, 125, 100, 100, 125, 125];

export function FixedAssetPdf({
  rows,
  title,
  company,
  periodLabel,
  schedule,
}: {
  rows: CsvCell[][];
  title: string;
  company: string;
  periodLabel: string;
  schedule: boolean;
}) {
  const layout = schedule ? SCHEDULE_WIDTHS : LEDGER_WIDTHS;
  return (
    <ReportDocument
      title={title}
      company={company}
      periodLabel={periodLabel}
      orientation="landscape"
    >
      <PdfTable style={{ fontSize: 7.5 }}>
        {rows.map((row, index) => (
          <PdfRow key={index} variant={index === 0 ? "header" : "body"} fixed={index === 0}>
            {row.map((value, column) => (
              <PdfCell
                key={column}
                flex={layout[column] ?? 1}
                align={typeof value === "bigint" ? "right" : "left"}
              >
                {typeof value === "bigint" ? formatYen(value) : value}
              </PdfCell>
            ))}
          </PdfRow>
        ))}
      </PdfTable>
    </ReportDocument>
  );
}
