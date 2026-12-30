import { isFoundingYear } from "@niho-finance/ledger";
import { FilingShareholdersForm } from "../../closing/_filing/filing-form";
import { WORKERS_COMPENSATION_INDUSTRIES } from "@niho-finance/payroll";
import { LaborInsuranceForm } from "./labor-insurance-form";
import {
  getCompany,
  getLaborInsuranceSettings,
  listFiscalYears,
  loadFilingShareholders,
} from "@niho-finance/db";
import type { Metadata } from "next";
import { CompanyForm } from "@/components/settings/company-form";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { toCompanyFormValues } from "@/lib/form-values";
import { FirstMonthGuideSetting } from "@/app/(app)/_components/first-month-guide-setting";
import { saveCompanyAction } from "../actions";
import { LocalTaxForm } from "./local-tax-form";
import { ElectronicBooksNoticeForm } from "./electronic-books-notice-form";
import { InvoiceBuildingNameForm } from "./invoice-building-name-form";

export const metadata: Metadata = { title: "事業所" };

/** 設定 › 事業所: company details and the line printed beneath the issuer's address (10 §4.1). */
export default async function CompanySettingsPage() {
  const prisma = await db();
  const company = await getCompany(prisma);
  const [fiscalYears, labor] = await Promise.all([
    listFiscalYears(prisma),
    getLaborInsuranceSettings(prisma),
  ]);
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
          allowFoundingEdit={
            !!company && !!fiscalYears[0] && !isFoundingYear(fiscalYears[0], company.foundedOn)
          }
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
      {company ? (
        <>
          <LocalTaxForm initial={company.localTax} />
          <ElectronicBooksNoticeForm
            key={`${company.electronicBooksNoticeFiledOn}-${company.electronicBooksNoticeOptedOut}`}
            filedOn={company.electronicBooksNoticeFiledOn}
            optedOut={company.electronicBooksNoticeOptedOut}
          />
        </>
      ) : null}
      <FilingShareholdersForm shareholders={shareholders} />
      {labor ? (
        <section className="mt-5 border-t border-border py-5">
          <LaborInsuranceForm initial={labor} industries={WORKERS_COMPENSATION_INDUSTRIES} />
        </section>
      ) : null}
      <FirstMonthGuideSetting />
    </>
  );
}
