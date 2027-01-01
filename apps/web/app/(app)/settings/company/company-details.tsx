import type { CompanySettings } from "@niho-finance/db";
import { formatDate } from "@/lib/format";

/** 設定 › 会社情報 for those who cannot change it (10 §4.1): the saved values, read-only. */
export function CompanyDetails({ company }: { company: CompanySettings | null }) {
  if (!company) return null;
  const rows = [
    ["商号", company.name],
    ["カナ", company.nameKana],
    ["代表者", company.representative],
    ["住所", company.address],
    ["設立日", formatDate(company.foundedOn)],
    ["決算月", `${company.fiscalYearEndMonth} 月`],
    ["法人番号", company.corporateNumber],
    ["インボイス登録番号", company.invoiceRegistrationNumber],
    ["登録日", company.invoiceRegisteredOn && formatDate(company.invoiceRegisteredOn)],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-[12px] font-bold text-muted">{label}</dt>
          <dd className="num text-left text-[14px] break-words">{value || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
