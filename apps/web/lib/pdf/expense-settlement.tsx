import { Document, Image, Page, Text, View } from "@react-pdf/renderer";
import type { ExpenseSettlement } from "@niho-finance/db";
import { expenseLineDetails, formatYen } from "@niho-finance/ledger";
import { renderPdf } from "./render";
import { pdfStyles } from "./styles";
import { PdfCell, PdfRow, PdfTable } from "./table";

type ReceiptImage = { filename: string; bytes: Buffer };

export function renderExpenseSettlementPdf(
  data: ExpenseSettlement,
  images: readonly ReceiptImage[],
) {
  return renderPdf(
    <Document title="立替精算書" language="ja">
      <Page size="A4" style={pdfStyles.page}>
        <Text style={pdfStyles.title}>立替精算書</Text>
        <View style={{ marginVertical: 12 }}>
          <Text>{data.name} 様</Text>
          <Text>支払日 · {data.paidOn}</Text>
        </View>
        <PdfTable>
          <PdfRow variant="header">
            <PdfCell width={80}>利用日</PdfCell>
            <PdfCell flex={1}>内容・区間</PdfCell>
            <PdfCell width={80} align="right">
              金額（円）
            </PdfCell>
          </PdfRow>
          {data.lines.map((line, index) => (
            <PdfRow key={index}>
              <PdfCell width={80}>{line.spentOn}</PdfCell>
              <PdfCell flex={1}>
                {line.description}
                {line.detail ? "\n" + expenseLineDetails(line.detail) : ""}
                {line.transport
                  ? `\n${line.transport.departure} → ${line.transport.arrival} · 片道 ${formatYen(BigInt(line.transport.oneWayFare))} 円・${line.transport.direction === "round_trip" ? "往復" : "片道"}`
                  : ""}
              </PdfCell>
              <PdfCell width={80} align="right">
                {formatYen(line.amount)}
              </PdfCell>
            </PdfRow>
          ))}
          <PdfRow>
            <PdfCell width={80}>合計</PdfCell>
            <PdfCell flex={1}> </PdfCell>
            <PdfCell width={80} align="right">
              {formatYen(data.total)}
            </PdfCell>
          </PdfRow>
        </PdfTable>
      </Page>
      {images.map(({ filename, bytes }, index) => (
        <Page key={index} size="A4" style={pdfStyles.page}>
          <Text style={pdfStyles.heading}>証憑 · {filename}</Text>
          <Image
            src={{ data: bytes, format: "jpg" }}
            style={{ width: "100%", height: 690, objectFit: "contain" }}
          />
        </Page>
      ))}
    </Document>,
  );
}
