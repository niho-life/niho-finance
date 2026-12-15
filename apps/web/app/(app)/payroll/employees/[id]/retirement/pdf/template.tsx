import type { loadRetirement } from "@niho-finance/db";
import { formatYenDisplay } from "@/lib/format";
import { ReportDocument } from "@/lib/pdf/document";
import { PdfCell, PdfRow, PdfTable } from "@/lib/pdf/table";

const categories = {
  general: "一般退職手当等",
  short: "短期退職手当等",
  officer: "特定役員退職手当等",
  reviewed: "確認済みの区分・内訳は摘要参照",
};

export function RetirementCertificate({
  year,
  row,
  details,
}: NonNullable<Awaited<ReturnType<typeof loadRetirement>>> & { year: string }) {
  const section = details.declared
    ? "所得税法第201条第1項第1号・第2号適用分"
    : "所得税法第201条第3項適用分";
  const fields = [
    ["氏名", details.worker],
    ["住所又は居所", details.address],
    [`${year}年1月1日の住所`, details.januaryAddress],
    ["適用区分", section],
    ["退職手当等の区分", categories[details.category]],
    ["支払金額", formatYenDisplay(row.amount)],
    ["源泉徴収税額", formatYenDisplay(row.incomeTax)],
    ["市町村民税", formatYenDisplay(row.municipalTax)],
    ["都道府県民税", formatYenDisplay(row.prefecturalTax)],
    ["退職所得控除額", formatYenDisplay(BigInt(details.deduction))],
    ["勤続年数", `${details.years} 年`],
    ["就職年月日", details.from],
    ["退職年月日", details.leftOn],
    ["摘要", [details.disability ? "障害退職" : "", details.history].filter(Boolean).join("\n")],
    ["支払者・所在地", [details.payer, details.payerAddress].filter(Boolean).join("\u3000")],
  ];
  return (
    <ReportDocument
      title="退職所得の源泉徴収票・特別徴収票"
      company={details.payer}
      periodLabel={`${year}年分\u3000受給者交付用`}
    >
      <PdfTable>
        {fields.map(([label, value]) => (
          <PdfRow key={label}>
            <PdfCell width="31%">{label}</PdfCell>
            <PdfCell width="69%">{value}</PdfCell>
          </PdfRow>
        ))}
      </PdfTable>
    </ReportDocument>
  );
}
