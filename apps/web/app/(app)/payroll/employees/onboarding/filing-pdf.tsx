import { Text } from "@react-pdf/renderer";
import { ReportDocument } from "@/lib/pdf/document";
import { renderPdf } from "@/lib/pdf/render";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";

export function renderEmployeeFiling(data: {
  title: string;
  fields: string[][];
  wages: string[][];
}) {
  return renderPdf(
    <ReportDocument
      title={data.title}
      company={data.fields[0]?.[1] ?? ""}
      periodLabel="届出用の元データ"
    >
      <PdfTable>
        {data.fields.map(([label, value]) => (
          <PdfRow key={label}>
            <PdfCell width="35%">{label}</PdfCell>
            <PdfCell width="65%">{value || "—"}</PdfCell>
          </PdfRow>
        ))}
      </PdfTable>
      {data.wages.length ? (
        <>
          <Text>賃金の内訳</Text>
          <PdfTable>
            <PdfRow>
              {[
                "支給月",
                "支払日",
                "賃金額（円）",
                "賃金支払対象期間",
                "賃金支払基礎日数",
                "基礎時間（分）",
              ].map((title) => (
                <PdfCell key={title} width="16.666%">
                  {title}
                </PdfCell>
              ))}
            </PdfRow>
            {data.wages.map((row) => (
              <PdfRow key={row[0]}>
                {row.map((cell, index) => (
                  <PdfCell key={index} width="16.666%">
                    {cell}
                  </PdfCell>
                ))}
              </PdfRow>
            ))}
          </PdfTable>
        </>
      ) : null}
    </ReportDocument>,
  );
}
