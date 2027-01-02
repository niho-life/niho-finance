import { z } from "zod";
import type { CompanySettings } from "@niho-finance/db";
import type { CompanyFormValues } from "@/components/settings/company-form";

/** The stored company as the text the form fields start with. */
export function toCompanyFormValues(company: CompanySettings | null): CompanyFormValues {
  return {
    name: company?.name ?? "",
    nameKana: company?.nameKana ?? "",
    representative: company?.representative ?? "",
    address: company?.address ?? "",
    foundedOn: company?.foundedOn ?? "",
    fiscalYearEndMonth: String(company?.fiscalYearEndMonth ?? ""),
    corporateNumber: company?.corporateNumber ?? "",
    invoiceRegistrationNumber: company?.invoiceRegistrationNumber ?? "",
    invoiceRegisteredOn: company?.invoiceRegisteredOn ?? "",
  };
}

const shownSchema = z.record(z.string(), z.string());

/**
 * Two people may have the same settings open. A field left as it was shown keeps the value stored
 * now, so a save changes only what was typed (the form sends what it showed as `shown`).
 */
export function keepUntouched(formData: FormData, stored: Readonly<Record<string, string>>) {
  const sent = formData.get("shown");
  formData.delete("shown");
  if (typeof sent !== "string") return;
  for (const [name, value] of Object.entries(shownSchema.parse(JSON.parse(sent)))) {
    const now = stored[name];
    if (now !== undefined && formData.get(name) === value) formData.set(name, now);
  }
}
