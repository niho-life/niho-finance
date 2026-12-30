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

export interface PreBookSales extends FiscalYearPeriod {
  no: number;
  sales: Money;
  specificSales: Money;
  payroll: Money | null;
}

export type AssessmentRange = FiscalYearPeriod & { yearId: string; preBookSales?: Money };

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
export function consumptionTaxPeriods(
  target: AssessmentYear,
  books: readonly AssessmentYear[],
  preBook: readonly PreBookSales[] = [],
) {
  const first = firstFiscalYear(books);
  const years = [...preBook.map((year) => ({ ...year, id: `pre-book-${year.no}` })), ...books];
  const earliest = firstFiscalYear(years);
  const previous = years.find((year) => year.no === target.no - 1);
  const preceding = years.find((year) => year.no === target.no - 2);
  let basis: (AssessmentYear & { sales?: Money })[] = [];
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
  const missingBefore =
    first &&
    earliest &&
    earliest.no > 1 &&
    (target.no - 2 < earliest.no ||
      (preceding &&
        preceding.endDate < monthsAfterInclusive(preceding.startDate, 12) &&
        addDays(addMonthsClamped(target.startDate, -24), -1) < earliest.startDate))
      ? first.no
      : null;
  const specific = selectSpecificPeriod(previous, preceding);
  const specificInput = preBook.find((year) => specific?.yearId === `pre-book-${year.no}`);
  return {
    ...(specificInput ? { payroll: specificInput.payroll } : {}),
    ...(missingBefore ? { missingBefore } : {}),
    basis: basis.map((year) => ({
      yearId: year.id,
      ...(year.sales !== undefined ? { preBookSales: year.sales } : {}),
      startDate: year.startDate,
      endDate: year.endDate,
    })),
    specific:
      specificInput && specific
        ? { ...specific, preBookSales: specificInput.specificSales }
        : specific,
  };
}

export type ConsumptionTaxAssessment = (
  | { taxable: boolean; missingBefore?: never; missingCapital?: never }
  | { taxable: null; missingBefore: number; missingCapital?: never }
  | { taxable: null; missingCapital: true; missingBefore?: never }
) & {
  registered: boolean;
  capital?: Money;
  basis: {
    ranges: AssessmentRange[];
    sales: Money;
    annualized: Money;
    months: number;
    exceedsLimit: boolean;
  } | null;
  specific: { range: AssessmentRange; sales: Money; payroll?: Money | null } | null;
};

export function exceedsSpecificLimit(specific: ConsumptionTaxAssessment["specific"] | undefined) {
  return (
    !!specific &&
    specific.sales > TAXABLE_SALES_LIMIT &&
    (specific.payroll === null ||
      specific.payroll === undefined ||
      specific.payroll > TAXABLE_SALES_LIMIT)
  );
}

export function assessConsumptionTax(
  periods: ReturnType<typeof consumptionTaxPeriods>,
  registered: boolean,
  salesOf: (range: AssessmentRange) => Money,
  capital?: Money | null,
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
  const sales = periods.basis.reduce(
    (total, range) => total + (range.preBookSales ?? salesOf(range)),
    0n,
  );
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
    ? {
        range: periods.specific,
        sales: periods.specific.preBookSales ?? salesOf(periods.specific),
        ...(periods.payroll !== undefined ? { payroll: periods.payroll } : {}),
      }
    : null;
  const result = { registered, basis, specific };
  const taxable = registered || basis?.exceedsLimit === true || exceedsSpecificLimit(specific);
  if (basis || capital === undefined) return { ...result, taxable };
  if (capital === null)
    return taxable ? { ...result, taxable } : { ...result, taxable: null, missingCapital: true };
  return { ...result, capital, taxable: taxable || capital >= TAXABLE_SALES_LIMIT };
}
