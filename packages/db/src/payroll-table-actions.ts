import { addDays, dateParts, type CalendarDate } from "@niho-finance/ledger";
import {
  findEmploymentInsuranceTable,
  INSURANCE_SETTINGS_REQUIRED,
  type YearMonth,
  findKenpoTable,
  findYearEndTable,
  PayrollTableMissingError,
  shiftYearMonth,
  yearMonthOf,
  yearMonthLabel,
} from "@niho-finance/payroll";
import type { ActionItem } from "./action-center";

import type { getPayrollSettings } from "./payroll-settings-read";

export function payrollTableActionItems(
  today: CalendarDate,
  settings: Pick<
    Awaited<ReturnType<typeof getPayrollSettings>>,
    "kenpoPrefecture" | "employmentInsuranceBusiness"
  >,
  /** A company without employees is not asked for the payroll settings. */
  hasEmployees: boolean,
): ActionItem[] {
  const { kenpoPrefecture, employmentInsuranceBusiness } = settings;
  const through = addDays(today, 30);
  const month = yearMonthOf(today);
  const months = [month, shiftYearMonth(month, 1), shiftYearMonth(month, 2)].filter(
    (period) => `${period}-01` <= through,
  );
  const year = dateParts(today).year;
  const options = [
    {
      key: "health",
      name: "健康保険料率",
      href: "/payroll/settings",
      check: (month: YearMonth) => kenpoPrefecture && findKenpoTable(month, kenpoPrefecture),
    },
    {
      key: "employment",
      name: "雇用保険料率",
      href: "/payroll/settings",
      check: (month: YearMonth) =>
        employmentInsuranceBusiness &&
        findEmploymentInsuranceTable(month, employmentInsuranceBusiness),
    },
  ] as const;
  const items: ActionItem[] = [];
  if (hasEmployees && (!kenpoPrefecture || !employmentInsuranceBusiness)) {
    items.push({
      key: "payroll_table:settings",
      category: "payment",
      kind: "problem",
      date: today,
      title: INSURANCE_SETTINGS_REQUIRED,
      status: "未設定",
      label: "給与の設定を開く",
      href: "/payroll/settings",
    });
  }
  for (const { key, name, href, check } of options) {
    for (const period of months) {
      try {
        check(period);
      } catch (error) {
        if (!(error instanceof PayrollTableMissingError)) throw error;
        items.push({
          key: `payroll_table:${key}:${period}`,
          category: "payment",
          kind: "problem",
          date: `${period}-01`,
          title: `${yearMonthLabel(period)}分の${name}`,
          status: "表が未登録",
          label: "給与の設定を開く",
          href,
        });
        break;
      }
    }
  }
  const readinessDate = `${year}-11-01` as CalendarDate;
  if (readinessDate <= through) {
    try {
      findYearEndTable(year);
    } catch (error) {
      if (!(error instanceof PayrollTableMissingError)) throw error;
      items.push({
        key: `payroll_table:year-end:${year}`,
        category: "payment",
        kind: "problem",
        date: readinessDate,
        title: `${year}年分の年末調整の表`,
        status: "表が未登録",
        label: "年末調整を開く",
        href: `/payroll/year-end?year=${year}`,
      });
    }
  }
  return items;
}
