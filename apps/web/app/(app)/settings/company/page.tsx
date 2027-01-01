import { currentUser } from "@/lib/authz";
import { loadBranding } from "@/lib/branding";
import { BrandingForm } from "./branding-form";
import { isFoundingYear } from "@niho-finance/ledger";
import { FilingShareholdersForm } from "../../closing/_filing/filing-form";
import { WORKERS_COMPENSATION_INDUSTRIES } from "@niho-finance/payroll";
import { LaborInsuranceForm } from "./labor-insurance-form";
import {
  getCompany,
  getLaborInsuranceSettings,
  listFiscalYears,
  todayInJapan,
  loadFilingShareholders,
} from "@niho-finance/db";
import type { Metadata } from "next";
import { CompanyForm } from "@/components/settings/company-form";
import { PageHeader } from "@/components/ui/page-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { toCompanyFormValues } from "@/lib/form-values";
import { FirstMonthGuideSetting } from "@/app/(app)/_components/first-month-guide-setting";
import { ExternalTaxForm } from "@/components/settings/external-tax-form";
import { saveExternalTax, saveCompanyAction } from "../actions";
import { LocalTaxForm } from "./local-tax-form";
import { ElectronicBooksNoticeForm } from "./electronic-books-notice-form";
import { InvoiceBuildingNameForm } from "./invoice-building-name-form";

export const metadata: Metadata = { title: "事業所" };

/** 設定 › 事業所: company details and the line printed beneath the issuer's address (10 §4.1). */
export default async function CompanySettingsPage() {
  const prisma = await db();
  const { books } = await loadCompanyFeatures();
  const company = await getCompany(prisma);
  const user = await currentUser();
  const branding =
    user.state !== "unregistered" && user.role === "owner" && company ? await loadBranding() : null;
  const [fiscalYears, labor] = await Promise.all([
    listFiscalYears(prisma),
    getLaborInsuranceSettings(prisma),
  ]);
  const today = todayInJapan();
  const current =
    fiscalYears.find((y) => y.startDate <= today && today <= y.endDate) ?? fiscalYears.at(-1);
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
          books={books}
          locked={fiscalYears.length > 0}
          allowFoundingEdit={
            !!company && !!fiscalYears[0] && !isFoundingYear(fiscalYears[0], company.foundedOn)
          }
          submitLabel="保存"
          showRegisteredOn
          savedMessage="事業所を保存しました"
        />
        {!books && current && (
          <div className="mt-5 border-t border-border pt-5">
            <h2 className="font-bold">消費税</h2>
            <ExternalTaxForm
              action={saveExternalTax}
              initial={current.consumptionTax === "exempt" ? "exempt" : "general"}
            />
          </div>
        )}
        <div className="mt-5 border-t border-border pt-5">
          <InvoiceBuildingNameForm
            key={company?.invoiceBuildingName}
            initial={company?.invoiceBuildingName ?? null}
          />
        </div>
        {branding && <BrandingForm key={JSON.stringify(branding)} initial={branding} />}
      </section>
      {books && company ? (
        <>
          <LocalTaxForm initial={company.localTax} />
          <ElectronicBooksNoticeForm
            key={`${company.electronicBooksNoticeFiledOn}-${company.electronicBooksNoticeOptedOut}`}
            filedOn={company.electronicBooksNoticeFiledOn}
            optedOut={company.electronicBooksNoticeOptedOut}
          />
        </>
      ) : null}
      {books ? <FilingShareholdersForm shareholders={shareholders} /> : null}
      {labor ? (
        <section className="mt-5 border-t border-border py-5">
          <LaborInsuranceForm initial={labor} industries={WORKERS_COMPENSATION_INDUSTRIES} />
        </section>
      ) : null}
      {books ? <FirstMonthGuideSetting /> : null}
    </>
  );
}
