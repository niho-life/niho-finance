import {
  addDays,
  dateParts,
  daysBetween,
  lastDayOfMonth,
  type CalendarDate,
} from "@niho-finance/ledger";
import { addMonthsClamped } from "./leave";
import { yearMonthOf, yearMonthParts, type YearMonth } from "./month";
import type { PayrollCoverage } from "./payroll";

export const ABSENCE_KINDS = ["maternity", "childcare", "caregiving"] as const;
export type AbsenceKind = (typeof ABSENCE_KINDS)[number];
export const ABSENCE_LABELS: Record<AbsenceKind, string> = {
  maternity: "産前産後休業",
  childcare: "育児休業",
  caregiving: "介護休業",
};

export interface InsuranceAbsence {
  kind: AbsenceKind;
  from: CalendarDate;
  through: CalendarDate;
  workedOn: readonly CalendarDate[];
}

const shortLeaveRuleFrom = "2022-10-01";

export function monthlyLeaveExemption(
  periods: readonly InsuranceAbsence[],
  month: YearMonth,
): boolean {
  let childcareDays = 0;
  for (const period of periods) {
    if (period.kind === "caregiving") continue;
    const starts = yearMonthOf(period.from);
    const after = yearMonthOf(addDays(period.through, 1));
    if (starts <= month && month < after) return true;
    if (
      period.kind === "childcare" &&
      period.from >= shortLeaveRuleFrom &&
      starts === month &&
      after === month
    )
      childcareDays += daysBetween(period.from, period.through) + 1 - period.workedOn.length;
  }
  return childcareDays >= 14;
}

export function bonusLeaveExemption(
  periods: readonly InsuranceAbsence[],
  month: YearMonth,
): boolean {
  const { year, month: number } = yearMonthParts(month);
  const end = lastDayOfMonth(year, number);
  let childcare: { from: CalendarDate; through: CalendarDate } | null = null;
  for (const period of [...periods].sort((a, b) => a.from.localeCompare(b.from))) {
    if (period.kind === "maternity" && period.from <= end && end <= period.through) return true;
    if (period.kind !== "childcare") continue;
    if (childcare && period.from <= addDays(childcare.through, 1)) {
      if (period.through > childcare.through) childcare.through = period.through;
    } else {
      childcare = { from: period.from, through: period.through };
    }
    const nextMonth = addMonthsClamped(childcare.from, 1);
    const moreThanOneMonth =
      dateParts(nextMonth).day < dateParts(childcare.from).day ? addDays(nextMonth, 1) : nextMonth;
    if (
      childcare.from <= end &&
      end <= childcare.through &&
      (childcare.from < shortLeaveRuleFrom || childcare.through >= moreThanOneMonth)
    )
      return true;
  }
  return false;
}

export function coverageAfterLeave(coverage: PayrollCoverage, exempt: boolean): PayrollCoverage {
  return exempt ? { ...coverage, health: false, care: false, pension: false } : coverage;
}
