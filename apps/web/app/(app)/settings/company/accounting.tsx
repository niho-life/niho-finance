import { features } from "@/features";
import { isFoundingYear } from "@niho-finance/ledger";
import { WORKERS_COMPENSATION_INDUSTRIES } from "@niho-finance/payroll";
import { LaborInsuranceForm } from "./labor-insurance-form";
import {
  getCompany,
  getLaborInsuranceSettings,
  listFiscalYears,
  todayInJapan,
} from "@niho-finance/db";

import { CompanyForm } from "@/components/settings/company-form";
import { PageHeader } from "@/components/ui/page-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { toCompanyFormValues } from "@/lib/form-values";
import { ExternalTaxForm } from "@/components/settings/external-tax-form";
import { updateCompanyTax } from "../external-tax";
import { authorizeAction } from "@/lib/authz";
import type { ActionResult } from "@/lib/action-types";
import { requireBooks } from "@/lib/books-guard";
import { recordNotice } from "../electronic-books-notice";
import { saveCompanyAction } from "../features/actions";
import { ElectronicBooksNoticeForm } from "./electronic-books-notice-form";
import { InvoiceBuildingNameForm } from "./invoice-building-name-form";

/** 設定 › 事業所: company details and the line printed beneath the issuer's address (10 §4.1). */
export async function AccountingCompanySettings() {
  async function saveExternalTax(form: FormData): Promise<ActionResult> {
    "use server";
    const denied = await authorizeAction("owner");
    if (denied) return denied;
    return updateCompanyTax(form);
  }
  async function saveElectronicBooksNoticeAction(formData: FormData): Promise<ActionResult> {
    "use server";
    const denied = await authorizeAction("owner");
    if (denied) return denied;
    await requireBooks();
    return recordNotice(formData);
  }
  const client = await db();
  const { books } = await loadCompanyFeatures();
  const company = await getCompany(client);
  const [fiscalYears, labor] = await Promise.all([
    listFiscalYears(client),
    getLaborInsuranceSettings(client),
  ]);
  const today = todayInJapan();
  const current =
    fiscalYears.find((y) => y.startDate <= today && today <= y.endDate) ?? fiscalYears.at(-1);
  const initial = toCompanyFormValues(company);
  const bookSettings = await features
    .find((feature) => feature.companyBookSettings)
    ?.companyBookSettings?.(client, company);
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
      </section>
      {books && company ? (
        <>
          {bookSettings?.localTax}
          <ElectronicBooksNoticeForm
            action={saveElectronicBooksNoticeAction}
            key={`${company.electronicBooksNoticeFiledOn}-${company.electronicBooksNoticeOptedOut}`}
            filedOn={company.electronicBooksNoticeFiledOn}
            optedOut={company.electronicBooksNoticeOptedOut}
          />
        </>
      ) : null}
      {books ? bookSettings?.filing : null}
      {labor ? (
        <section className="mt-5 border-t border-border py-5">
          <LaborInsuranceForm initial={labor} industries={WORKERS_COMPENSATION_INDUSTRIES} />
        </section>
      ) : null}
      {books ? bookSettings?.guide : null}
    </>
  );
}
