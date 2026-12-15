import { FilingShareholdersForm } from "../../closing/_filing/filing-form";
import { getCompany, listFiscalYears, loadFilingShareholders } from "@niho-finance/db";
import type { Metadata } from "next";
import { CompanyForm } from "@/components/settings/company-form";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { toCompanyFormValues } from "@/lib/form-values";
import { FirstMonthGuideSetting } from "@/app/(app)/_components/first-month-guide-setting";
import { saveCompanyAction } from "../actions";
import { ElectronicBooksNoticeForm } from "./electronic-books-notice-form";
import { InvoiceBuildingNameForm } from "./invoice-building-name-form";

export const metadata: Metadata = { title: "事業所" };

/** 設定 › 事業所: company details and the line printed beneath the issuer's address (10 §4.1). */
export default async function CompanySettingsPage() {
  const prisma = await db();
  const company = await getCompany(prisma);
  const fiscalYears = await listFiscalYears(prisma);
  const initial = toCompanyFormValues(company);
  const shareholders = await loadFilingShareholders(prisma);
  return (
    <>
      <PageHeader title="事業所" back={{ href: "/settings", label: "設定" }} />
      <section className="rounded-card border border-border bg-surface px-5 py-5">
        {/* Remounted with the saved values after a save (normalized numbers show as stored). */}
        <CompanyForm
          key={JSON.stringify(initial)}
          action={saveCompanyAction}
          initial={initial}
          locked={fiscalYears.length > 0}
          submitLabel="保存"
          showRegisteredOn
          savedMessage="事業所を保存しました"
        />
        <div className="mt-5 border-t border-border pt-5">
          <InvoiceBuildingNameForm
            key={company?.invoiceBuildingName}
            initial={company?.invoiceBuildingName ?? null}
          />
        </div>
      </section>
      <FilingShareholdersForm shareholders={shareholders} />
      {company ? (
        <ElectronicBooksNoticeForm
          key={`${company.electronicBooksNoticeFiledOn}-${company.electronicBooksNoticeOptedOut}`}
          filedOn={company.electronicBooksNoticeFiledOn}
          optedOut={company.electronicBooksNoticeOptedOut}
        />
      ) : null}
      <FirstMonthGuideSetting />
    </>
  );
}
