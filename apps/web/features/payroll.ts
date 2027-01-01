import { AccountingExportSettings } from "@/app/(app)/settings/export/accounting";
import { accountingDownload } from "@/app/(app)/settings/export/download/accounting";
import { AccountingCompanySettings } from "@/app/(app)/settings/company/accounting";
import { payrollResource, employeesResource } from "@niho-finance/api";
import {
  activePayrollNoticeIds,
  activeLaborNoticeIds,
  queueDuePayrollDeliveries,
  queueYearEndReminders,
} from "@niho-finance/db";
import { PayrollProfile } from "@/app/me/profile/payroll";
import { accountingSetup } from "./accounting-setup";
import { workforceNav } from "./workforce-nav";
import type { Feature } from "./types";
const SECTIONS = [
  { key: "employees", href: "/payroll/employees", label: "従業員" },
  { key: "monthly", href: "/payroll", label: "毎月" },
  { key: "annual", href: "/payroll/annual", label: "年次" },
] as const;

export const payroll: Feature = {
  Profile: PayrollProfile,
  scopes: [payrollResource, employeesResource],
  ExportSettings: AccountingExportSettings,
  exportDownload: accountingDownload,
  CompanySettings: AccountingCompanySettings,
  setup: accountingSetup,
  nav: {
    ...workforceNav,
    payroll: { sections: SECTIONS, settings: "/payroll/settings" },
    selfService: [
      { href: "/me/payslips", label: "給与明細", enabled: true, requiresEmployee: true },
      {
        href: "/me/year-end",
        label: "年末調整",
        enabled: true,
        requiresEmployee: true,
        requiresYearEndRequest: true,
      },
    ],
  },
  payrollNotices: { activePayrollNoticeIds, activeLaborNoticeIds },
  async notify(db, startedAt) {
    await queueDuePayrollDeliveries(db, startedAt);
    await queueYearEndReminders(db, startedAt);
  },
};
