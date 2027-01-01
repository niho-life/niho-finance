import { AccountingExportSettings } from "@/app/(app)/settings/export/accounting";
import { accountingDownload } from "@/app/(app)/settings/export/download/accounting";
import { AccountingCompanySettings } from "@/app/(app)/settings/company/accounting";
import { invoicesResource } from "@niho-finance/api";
import { accountingSetup } from "./accounting-setup";
import { invoicingNav } from "./invoicing-nav";
import type { Feature } from "./types";
export const invoicing: Feature = {
  scopes: [invoicesResource],
  ExportSettings: AccountingExportSettings,
  exportDownload: accountingDownload,
  CompanySettings: AccountingCompanySettings,
  setup: accountingSetup,
  nav: invoicingNav,
};
