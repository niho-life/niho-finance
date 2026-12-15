import { LABOR_NOTICE_FIELDS, type loadLaborNotice } from "@niho-finance/db";
import { Text } from "@react-pdf/renderer";
import { downloadResponse } from "./download";
import { ReportDocument } from "./document";
import { renderPdf } from "./render";
import { PdfCell, PdfRow, PdfTable } from "./table";

export async function laborNoticeResponse(
  notice: NonNullable<Awaited<ReturnType<typeof loadLaborNotice>>>,
) {
  const { terms } = notice;
  const title = terms.signature ? "労働条件通知書 兼 雇用契約書" : "労働条件通知書";
  const rows = [
    ["労働者氏名", notice.worker + " 様"],
    [
      "使用者・所在地",
      [notice.company, notice.address, notice.representative].filter(Boolean).join("\u3000"),
    ],
    [
      "契約期間",
      terms.endsOn
        ? `${terms.startsOn} ～ ${terms.endsOn}`
        : `${terms.startsOn} から期間の定めなし`,
    ],
    ...(terms.endsOn
      ? [
          ["更新の有無と判断基準", terms.renewal],
          ["更新の上限", terms.renewalLimit],
          ["更新上限の変更理由", terms.limitReason],
        ]
      : []),
    ...(notice.conversionAvailable
      ? [
          [
            "無期転換の申込機会",
            "この契約の満了日までに申し込むと、満了日の翌日から無期労働契約に転換します。",
          ],
          ["無期転換後の労働条件", terms.conversion],
        ]
      : []),
    ...Object.entries(LABOR_NOTICE_FIELDS).map(([name, label]) => [
      label,
      terms[name as keyof typeof LABOR_NOTICE_FIELDS],
    ]),
    ["その他の労働条件", terms.additional],
  ];
  const bytes = await renderPdf(
    <ReportDocument
      title={title}
      company={notice.company}
      periodLabel={`第 ${notice.version} 版\u3000${notice.issuedAt.toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" })}`}
    >
      <PdfTable>
        {rows
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <PdfRow key={String(label)}>
              <PdfCell width="29%">{label}</PdfCell>
              <PdfCell width="71%">{value}</PdfCell>
            </PdfRow>
          ))}
      </PdfTable>
      {terms.signature ? (
        <Text style={{ marginTop: 16 }}>
          {
            "契約締結日\u3000\u3000\u3000\u3000\u3000使用者署名\u3000\u3000\u3000\u3000\u3000\u3000\u3000\u3000\u3000\u3000労働者署名"
          }
        </Text>
      ) : null}
    </ReportDocument>,
  );
  return downloadResponse(bytes, {
    contentType: "application/pdf",
    fileName: `labor-notice-${notice.version}.pdf`,
    utf8FileName: `労働条件通知書-第${notice.version}版.pdf`,
  });
}
