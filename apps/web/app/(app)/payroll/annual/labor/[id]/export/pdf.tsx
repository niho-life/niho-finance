import { Text } from "@react-pdf/renderer";
import { ReportDocument } from "@/lib/pdf/document";
import { renderPdf } from "@/lib/pdf/render";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";

export async function laborPdf(data: {
  title: string;
  name: string;
  period: string;
  headers: string[];
  rows: string[][];
}) {
  const { headers, rows } = data;
  const wide = headers.length > 10;
  const width = `${100 / headers.length}%`;
  return renderPdf(
    <ReportDocument
      title={data.title}
      company={data.name}
      periodLabel={data.period}
      orientation={wide ? "portrait" : "landscape"}
    >
      {wide ? (
        rows.map((row, index) => (
          <PdfTable key={index}>
            <PdfRow>
              <PdfCell width="35%">{headers[0]}</PdfCell>
              <PdfCell width="65%">{row[0]}</PdfCell>
            </PdfRow>
            {headers.slice(1).map((header, position) => (
              <PdfRow key={header}>
                <PdfCell width="35%">{header}</PdfCell>
                <PdfCell width="65%">{row[position + 1] || "—"}</PdfCell>
              </PdfRow>
            ))}
          </PdfTable>
        ))
      ) : (
        <PdfTable>
          <PdfRow>
            {headers.map((value, index) => (
              <PdfCell width={width} key={index}>
                {value}
              </PdfCell>
            ))}
          </PdfRow>
          {rows.map((row, index) => (
            <PdfRow key={index}>
              {row.map((value, column) => (
                <PdfCell key={column} width={width}>
                  <Text>{value || "—"}</Text>
                </PdfCell>
              ))}
            </PdfRow>
          ))}
        </PdfTable>
      )}
    </ReportDocument>,
  );
}
