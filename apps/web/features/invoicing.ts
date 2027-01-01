import { SupplierDocumentsPage } from "@/app/(app)/expenses/_components/supplier-documents-page";
import { ExpenseDocumentTabs } from "@/app/(app)/expenses/_components/expense-document-tabs";
import { NewPurchasePayablePage } from "@/app/(app)/expenses/orders/[id]/payable/order";
import { hasIssueRequestEntry } from "@/app/me/issue-requests/entry";
import { AccountingExportSettings } from "@/app/(app)/settings/export/accounting";
import { accountingDownload } from "@/app/(app)/settings/export/download/accounting";
import { AccountingCompanySettings } from "@/app/(app)/settings/company/accounting";
import { accountingSetup } from "./accounting-setup";
import { invoicingNav } from "./invoicing-nav";
import type { Feature } from "./types";
export const invoicing: Feature = {
  supplierDocuments: { SupplierDocumentsPage, ExpenseDocumentTabs, NewPurchasePayablePage },
  hasIssueRequestEntry,
  actionCategories: ["sales"],
  routes: ["(app)/expenses/orders", "(app)/sales", "(app)/invoices", "me/issue-requests"],
  ExportSettings: AccountingExportSettings,
  exportDownload: accountingDownload,
  CompanySettings: AccountingCompanySettings,
  setup: accountingSetup,
  nav: invoicingNav,
};
