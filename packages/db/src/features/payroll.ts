import { payAverage } from "../pay-average";
import { features } from "./index";
import { calendarDeadlines, deadlineActions, loadDeadlines } from "./deadline-actions";
import { payrollTransfers } from "../payroll-transfers";
import { trialBalancesForBackup } from "../backup-trial-balance";
import { seedAccounting } from "../seed-accounting";
import { accountingSetup } from "./accounting-setup";
import { type CalendarDate } from "@niho-finance/ledger";
import type { Db } from "../audit";
import { LABOR_INSURANCE_FILING_PREFIX } from "../labor-insurance";
import { yearEndReviewActionItems } from "../year-end-self-service";
import { payrollUnconfirmedActions } from "../payroll-edit-draft";
import { getPayrollSettings } from "../payroll-settings-read";
import { payrollTableActionItems } from "../payroll-table-actions";
import { payrollRevisionActionItems } from "../payroll-filings";
import { residentTaxActionItems } from "../resident-tax";
import { payrollDeliveryActionItems } from "../payroll-delivery";
import { listProfileChanges, onboardingActionItems } from "../payroll-onboarding";
import { syncLaborRenewalDates } from "../labor-insurance";
import type { ActionItem, ActionOptions } from "../action-center";
import { assertLeaveAfterRuns } from "../payroll";
import { toDbDate } from "../dates";
import type { Feature } from "./types";
import { enabledFeatures, featureColumns } from "../company-features";
import { serviceContractCalendarHref } from "../contract-calendar";

async function* actions(db: Db, today: CalendarDate, options: ActionOptions) {
  const items: ActionItem[] = [];
  if (options.commentRole === "viewer") return;
  if (options.payrollDetail) {
    const [settings, employeeCount, ...work] = await Promise.all([
      getPayrollSettings(db),
      db.employee.count({ where: { payrollReady: true } }),
      onboardingActionItems(db),
      payrollDeliveryActionItems(db),
      residentTaxActionItems(db),
      payrollRevisionActionItems(db, today),
      yearEndReviewActionItems(db),
    ]);
    const missing = await db.employee.count({
      where: {
        payrollReady: false,
        isActive: true,
        hiredOn: { lte: toDbDate(today) },
        OR: [{ leftOn: null }, { leftOn: { gte: toDbDate(today) } }],
      },
    });
    if (missing && enabledFeatures(await db.company.findFirst({ select: featureColumns })).payroll)
      items.push({
        key: "payroll-missing-employees",
        kind: "problem",
        category: "record",
        date: null,
        title: "給与の情報が未登録",
        status: missing + " 人",
        label: "給与の情報を登録する",
        href: "/payroll/employees",
      });
    items.push(...work.flat(), ...payrollTableActionItems(today, settings, employeeCount > 0));
  }
  yield items.splice(0);
  if (options.payrollDetail) {
    items.push(...(await payrollUnconfirmedActions(db, today)));
    for (const { employee, changeRequestId } of await listProfileChanges(db)) {
      items.push({
        key: `employee-profile-change:${changeRequestId}`,
        kind: "problem",
        category: "record",
        date: null,
        title: `${employee.name}の登録情報の変更届`,
        status: "確認待ち",
        label: "変更届を確認する",
        href: "/payroll/employees/profile-changes",
      });
    }
  }
  yield items;
  if (!features.some((feature) => feature.statements)) {
    const deadlines = await loadDeadlines(db, today);
    const payrollDeadlines = deadlines.filter((item) => !serviceContractCalendarHref(item.ruleKey));
    yield await deadlineActions(db, payrollDeadlines, options, new Map(), new Set(), new Set());
  }
}

async function openWork(db: Db) {
  const payroll = await db.calendarItem.count({
    where: {
      completedAt: null,
      OR: ["payroll.", LABOR_INSURANCE_FILING_PREFIX].map((startsWith) => ({
        ruleKey: { startsWith },
      })),
    },
  });
  return { payroll };
}

export const payroll: Feature = {
  ...calendarDeadlines,
  payAverage,
  transferSources: [payrollTransfers],
  keys: ["payroll"],
  setup: accountingSetup,
  seed: seedAccounting,
  trialBalances: trialBalancesForBackup,
  actions,
  openWork,
  async beforeEmployeeSave(tx, { before, after }) {
    if (before && after.leftOn && before.leftOn !== after.leftOn)
      await assertLeaveAfterRuns(tx, after.id, after.leftOn);
  },
  async onSwitch(tx, { key, actor }) {
    if (key === "payroll") await syncLaborRenewalDates(tx, actor);
  },
};
