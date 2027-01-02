import {
  BillingSection,
  BillingAmounts,
  BillingHeadline,
  BillingStatus,
} from "@/app/(app)/sales/customer-billing";
import { PartnerPicker } from "@/components/partners/partner-picker";
import { SupplierDocumentsPage } from "@/app/(app)/expenses/_components/supplier-documents-page";
import { ExpenseDocumentTabs } from "@/app/(app)/expenses/_components/expense-document-tabs";
import { NewPurchasePayablePage } from "@/app/(app)/expenses/orders/[id]/payable/order";
import { hasIssueRequestEntry } from "@/app/me/issue-requests/entry";
import { AccountingExportSettings } from "@/app/(app)/settings/export/accounting";
import { accountingDownload } from "@/app/(app)/settings/export/download/accounting";
import { AccountingCompanySettings } from "@/app/(app)/settings/company/accounting";
import { accountingSetup } from "./accounting-setup";
import { invoicingNav } from "./invoicing-nav";
import { notifications } from "./destinations";
import type { Feature } from "./types";
import { invoicePdfsJob } from "./invoice-pdfs";
export const invoicing: Feature = {
  PartnerPicker,
  billingView: {
    Section: BillingSection,
    Amounts: BillingAmounts,
    Headline: BillingHeadline,
    Status: BillingStatus,
  },
  supplierDocuments: { SupplierDocumentsPage, ExpenseDocumentTabs, NewPurchasePayablePage },
  hasIssueRequestEntry,
  actionCategories: ["sales"],
  notificationPaths: Object.values(notifications.invoicing),
  routes: [
    "(app)/expenses/orders",
    "(app)/expenses/page.tsx",
    "(app)/sales",
    "(app)/invoices",
    "(app)/settings/partners",
    "me/issue-requests",
    "api/documents/prepare",
    "api/documents/upload",
    "api/documents/complete",
    "api/documents/[id]/file",
    "api/jobs/read-document",
    "api/jobs/invoice-pdfs",
  ],
  jobs: ["invoice-pdfs"],
  runHandler: async (route, context) =>
    route === "invoice-pdfs" ? invoicePdfsJob(context) : undefined,
  ExportSettings: AccountingExportSettings,
  exportDownload: accountingDownload,
  CompanySettings: AccountingCompanySettings,
  setup: accountingSetup,
  nav: invoicingNav,
};
