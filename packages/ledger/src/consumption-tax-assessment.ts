import {
  addDays,
  addMonthsClamped,
  dateParts,
  isLastDayOfMonth,
  lastDayOfMonth,
  monthsAfterInclusive,
  parseCalendarDate,
  type CalendarDate,
} from "./date";
import { firstFiscalYear, type FiscalYearPeriod } from "./fiscal-year";
import type { Money } from "./money";

export const TAXABLE_SALES_LIMIT = 10_000_000n;
export const SIMPLIFIED_TAX_SALES_LIMIT = 50_000_000n;

interface AssessmentYear extends FiscalYearPeriod {
  id: string;
  no: number;
}

export type AssessmentRange = FiscalYearPeriod & { yearId: string };

/** Adjust the six-month end to the latest monthly closing date (消費税法施行令第 20 条の 6). */
function specificPeriodEnd({ startDate, endDate }: FiscalYearPeriod): CalendarDate {
  const halfYear = monthsAfterInclusive(startDate, 6);
  if (endDate <= halfYear) return endDate;
  const endIsMonthEnd = isLastDayOfMonth(endDate);
  const closingDay = dateParts(endDate).day;
  if (endIsMonthEnd) {
    if (isLastDayOfMonth(halfYear)) return halfYear;
    const { year, month } = dateParts(addMonthsClamped(halfYear, -1));
    return lastDayOfMonth(year, month);
  }
  const closingDateIn = (date: CalendarDate) => {
    const { year, month } = dateParts(date);
    const last = lastDayOfMonth(year, month);
    return closingDay >= dateParts(last).day
      ? last
      : parseCalendarDate(`${last.slice(0, 8)}${String(closingDay).padStart(2, "0")}`);
  };
  const candidate = closingDateIn(halfYear);
  return candidate <= halfYear ? candidate : closingDateIn(addMonthsClamped(halfYear, -1));
}

function periodMonths({ startDate, endDate }: FiscalYearPeriod): number {
  let months = 1;
  while (endDate > monthsAfterInclusive(startDate, months)) months += 1;
  return months;
}

function selectSpecificPeriod(
  previous?: AssessmentYear,
  preceding?: AssessmentYear,
): AssessmentRange | null {
  if (!previous) return null;
  const afterSpecificPeriod = addDays(specificPeriodEnd(previous), 1);
  const short =
    previous.endDate <= monthsAfterInclusive(previous.startDate, 7) ||
    previous.endDate < monthsAfterInclusive(afterSpecificPeriod, 2);
  if (short && !preceding) return null;
  const source = short ? preceding! : previous;
  return {
    yearId: source.id,
    startDate: source.startDate,
    endDate: specificPeriodEnd(source),
  };
}

/** The statutory basis when two fiscal years back is shorter than a calendar year. */
export function consumptionTaxPeriods(target: AssessmentYear, years: readonly AssessmentYear[]) {
  const previous = years.find((year) => year.no === target.no - 1);
  const preceding = years.find((year) => year.no === target.no - 2);
  let basis: AssessmentYear[] = [];
  if (preceding) {
    if (preceding.endDate >= monthsAfterInclusive(preceding.startDate, 12)) basis = [preceding];
    else {
      const from = addDays(addMonthsClamped(target.startDate, -24), -1);
      const until = addDays(addMonthsClamped(target.startDate, -12), -1);
      basis = years.filter(
        (year) => year.no < target.no && from <= year.startDate && year.startDate <= until,
      );
    }
  }
  const first = firstFiscalYear(years);
  const missingBefore =
    first &&
    first.no > 1 &&
    (target.no - 2 < first.no ||
      (preceding &&
        preceding.endDate < monthsAfterInclusive(preceding.startDate, 12) &&
        addDays(addMonthsClamped(target.startDate, -24), -1) < first.startDate))
      ? first.no
      : null;
  return {
    ...(missingBefore ? { missingBefore } : {}),
    basis: basis.map((year) => ({
      yearId: year.id,
      startDate: year.startDate,
      endDate: year.endDate,
    })),
    specific: selectSpecificPeriod(previous, preceding),
  };
}

export type ConsumptionTaxAssessment = (
  { taxable: boolean; missingBefore?: never } | { taxable: null; missingBefore: number }
) & {
  registered: boolean;
  basis: {
    ranges: AssessmentRange[];
    sales: Money;
    annualized: Money;
    months: number;
    exceedsLimit: boolean;
  } | null;
  specific: { range: AssessmentRange; sales: Money } | null;
};

export function assessConsumptionTax(
  periods: ReturnType<typeof consumptionTaxPeriods>,
  registered: boolean,
  salesOf: (range: AssessmentRange) => Money,
): ConsumptionTaxAssessment {
  if (periods.missingBefore)
    return {
      taxable: null,
      missingBefore: periods.missingBefore,
      registered,
      basis: null,
      specific: null,
    };
  const months = periods.basis.reduce((total, range) => total + periodMonths(range), 0);
  const sales = periods.basis.reduce((total, range) => total + salesOf(range), 0n);
  const annualized = months > 0 ? (sales * 12n) / BigInt(months) : 0n;
  const basis =
    months > 0
      ? {
          ranges: periods.basis,
          sales,
          annualized,
          months,
          exceedsLimit: annualized > TAXABLE_SALES_LIMIT,
        }
      : null;
  const specific = periods.specific
    ? { range: periods.specific, sales: salesOf(periods.specific) }
    : null;
  return {
    taxable:
      registered || basis?.exceedsLimit === true || (specific?.sales ?? 0n) > TAXABLE_SALES_LIMIT,
    registered,
    basis,
    specific,
  };
}
