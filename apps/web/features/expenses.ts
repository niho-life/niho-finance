import { AccountingExportSettings } from "@/app/(app)/settings/export/accounting";
import { accountingDownload } from "@/app/(app)/settings/export/download/accounting";
import { AccountingCompanySettings } from "@/app/(app)/settings/company/accounting";
import { queueOverdueExpenseApprovals } from "@niho-finance/db";
import { accountingSetup } from "./accounting-setup";
import { expensesNav } from "./expenses-nav";
import { expensesSettings } from "./expenses-settings";
import { EmployeeBankSettings } from "./employee-bank-settings";
import type { Feature } from "./types";
export const expenses: Feature = {
  routes: [
    "(app)/employees",
    "(app)/expenses/page.tsx",
    "(app)/expenses/new",
    "(app)/expenses/waiting",
    "(app)/payables/contracts/[id]/notice/page.tsx",
    "(app)/payables/transfers/[id]/file",
    "(app)/settings/expense-items",
    "(app)/settings/requests",
    "me/expenses",
    "me/payment-requests",
    "me/preapprovals",
  ],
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
