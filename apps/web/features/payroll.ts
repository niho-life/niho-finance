import { AccountingExportSettings } from "@/app/(app)/settings/export/accounting";
import { accountingDownload } from "@/app/(app)/settings/export/download/accounting";
import { AccountingCompanySettings } from "@/app/(app)/settings/company/accounting";
import {
  activePayrollNoticeIds,
  activeLaborNoticeIds,
  queueDuePayrollDeliveries,
  queueYearEndReminders,
} from "@niho-finance/db";
import { PayrollProfile } from "@/app/me/profile/payroll";
import { accountingSetup } from "./accounting-setup";
import { workforceNav } from "./workforce-nav";
import { navigation, notifications } from "./destinations";
import { completeCalendarItemAction, reopenCalendarItemAction } from "@/app/(app)/calendar/actions";
import type { Feature } from "./types";
const SECTIONS = [
  { key: "employees", href: "/payroll/employees", label: "従業員" },
  { key: "monthly", href: "/payroll", label: "毎月" },
  { key: "annual", href: "/payroll/annual", label: "年次" },
] as const;

export const payroll: Feature = {
  notificationPaths: Object.values(notifications.payroll),
  routes: [
    "(app)/employees",
    "(app)/payroll",
    "(app)/payables/transfers",
    "me/onboarding",
    "api/documents/upload",
    "me/payslips",
    "me/year-end",
  ],
  Profile: PayrollProfile,
  ExportSettings: AccountingExportSettings,
  exportDownload: accountingDownload,
  CompanySettings: AccountingCompanySettings,
  setup: accountingSetup,
  completeCalendarItem: completeCalendarItemAction,
  reopenCalendarItem: reopenCalendarItemAction,
  nav: {
    ...workforceNav,
    payroll: { sections: SECTIONS, settings: navigation.payroll.settings },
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
