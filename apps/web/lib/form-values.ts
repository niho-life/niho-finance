import type { CompanySettings } from "@niho-finance/db";
import type { CompanyFormValues } from "@/components/settings/company-form";

/** 決算月 before a company is registered (10-settings-and-setup §3 Step 1). */
export const DEFAULT_FISCAL_YEAR_END_MONTH = 9;

/** The stored company as the text the form fields start with. */
export function toCompanyFormValues(company: CompanySettings | null): CompanyFormValues {
  return {
    name: company?.name ?? "",
    nameKana: company?.nameKana ?? "",
    representative: company?.representative ?? "",
    address: company?.address ?? "",
    foundedOn: company?.foundedOn ?? "",
    fiscalYearEndMonth: String(company?.fiscalYearEndMonth ?? DEFAULT_FISCAL_YEAR_END_MONTH),
    corporateNumber: company?.corporateNumber ?? "",
    invoiceRegistrationNumber: company?.invoiceRegistrationNumber ?? "",
    invoiceRegisteredOn: company?.invoiceRegisteredOn ?? "",
  };
}
