import { AccountingExportSettings } from "@/app/(app)/settings/export/accounting";
import { accountingDownload } from "@/app/(app)/settings/export/download/accounting";
import { AccountingCompanySettings } from "@/app/(app)/settings/company/accounting";
import { queueOverdueExpenseApprovals } from "@niho-finance/db";
import { accountingSetup } from "./accounting-setup";
import { expensesNav } from "./expenses-nav";
import { notifications } from "./destinations";
import { expensesSettings } from "./expenses-settings";
import { EmployeeBankSettings } from "./employee-bank-settings";
import { PaymentsPage } from "@/app/(app)/expenses/payments";
import type { Feature } from "./types";
import { evidenceStagingJob } from "@/lib/jobs/evidence-staging";
export const expenses: Feature = {
  notificationPaths: Object.values(notifications.expenses),
  PaymentsPage,
  routes: [
    "(app)/employees",
    "(app)/expenses/page.tsx",
    "(app)/expenses/new",
    "(app)/payables/[id]/page.tsx",
    "(app)/payables/new",
    "(app)/settings/partners",
    "api/documents/prepare",
    "api/documents/upload",
    "api/documents/complete",
    "api/documents/readings",
    "api/documents/[id]/file",
    "api/documents/[id]/thumbnail",
    "api/jobs/read-document",
    "api/jobs/evidence-staging",
    "(app)/payables/contracts/[id]/notice/page.tsx",
    "(app)/payables/transfers/[id]/file",
    "(app)/settings/expense-items",
    "(app)/settings/requests",
    "me/expenses",
    "me/payment-requests",
    "me/preapprovals",
  ],
  jobs: ["evidence-staging"],
  runHandler: async (route, context) =>
    route === "evidence-staging" ? evidenceStagingJob(context, false) : undefined,
  ExportSettings: AccountingExportSettings,
  exportDownload: accountingDownload,
  CompanySettings: AccountingCompanySettings,
  setup: accountingSetup,
  EmployeeBankSettings,
  actionCategories: ["payment"],
  settings: expensesSettings,
  nav: {
    ...expensesNav,
    selfService: [
      {
        href: "/me/expenses",
        label: "申請",
        enabled: true,
        match: ["/me/payment-requests", "/me/issue-requests"],
      },
    ],
  },
  async notify(db, startedAt) {
    await queueOverdueExpenseApprovals(db, startedAt);
  },
};
