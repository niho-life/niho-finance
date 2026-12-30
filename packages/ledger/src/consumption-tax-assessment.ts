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

/** The first six months of a fiscal year, as 特定期間 counts them. */
export function specificPeriodOf(year: FiscalYearPeriod): FiscalYearPeriod {
  return { startDate: year.startDate, endDate: specificPeriodEnd(year) };
}

/** Less than two months are left between the first half of `year` and `endDate`. */
function twoMonthsLack(year: FiscalYearPeriod, endDate: CalendarDate): boolean {
  return endDate < monthsAfterInclusive(addDays(specificPeriodEnd(year), 1), 2);
}

/** 短期事業年度 (消費税法施行令 20 条の 5 第 1 項): it cannot be the 特定期間 of the next year. */
function isShortYear(year: FiscalYearPeriod): boolean {
  return (
    year.endDate <= monthsAfterInclusive(year.startDate, 7) || twoMonthsLack(year, year.endDate)
  );
}

function selectSpecificPeriod(
  previous: AssessmentYear | undefined,
  preceding: AssessmentYear | undefined,
  basis: readonly { id: string }[],
): AssessmentRange | null {
  if (!previous) return null;
  let source = previous;
  if (isShortYear(previous)) {
    // 同条第 2 項: the year before it stands in, unless it is part of the 基準期間 or too close.
    if (
      !preceding ||
      basis.some((year) => year.id === preceding.id) ||
      twoMonthsLack(preceding, previous.endDate)
    )
      return null;
    source = preceding;
  }
  return { yearId: source.id, ...specificPeriodOf(source) };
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
  // Years before the earliest known one exist only when it is not 第 1 期.
  const incomplete = !!earliest && earliest.no > 1;
  const missingBasis =
    incomplete &&
    target.no > 2 &&
    (!preceding ||
      (preceding.endDate < monthsAfterInclusive(preceding.startDate, 12) &&
        addDays(addMonthsClamped(target.startDate, -24), -1) < earliest.startDate));
  const missingSpecific =
    incomplete &&
    target.no > 1 &&
    (!previous || (target.no > 2 && !preceding && isShortYear(previous)));
  if (missingBasis) basis = [];
  const specific = selectSpecificPeriod(previous, preceding, basis);
  const specificInput = preBook.find((year) => specific?.yearId === `pre-book-${year.no}`);
  return {
    ...(specificInput ? { payroll: specificInput.payroll } : {}),
    ...(first && (missingBasis || missingSpecific) ? { missingBefore: first.no } : {}),
    ...(missingBasis ? { missingBasis } : {}),
    ...(missingSpecific ? { missingSpecific } : {}),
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

export interface ConsumptionTaxAssessment {
  /** `null` when what is known does not settle it. */
  taxable: boolean | null;
  /** 帳簿の最初の期, when the sales before it are needed and not entered. */
  missingBefore?: number;
  /** `basis` is unknown, not absent. */
  missingBasis?: boolean;
  /** `specific` is unknown, not absent. */
  missingSpecific?: boolean;
  /** 期首の資本金 decides and is not registered yet. */
  missingCapital?: true;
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
}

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
  const { missingBefore, missingBasis, missingSpecific } = periods;
  // 期首の資本金 decides only while there is no 基準期間 at all.
  const byCapital = !basis && !missingBasis && capital !== undefined;
  const taxable =
    registered ||
    basis?.exceedsLimit === true ||
    exceedsSpecificLimit(specific) ||
    (byCapital && capital !== null && capital >= TAXABLE_SALES_LIMIT);
  const missingCapital = !taxable && byCapital && capital === null;
  return {
    taxable: taxable || (missingBefore || missingCapital ? null : false),
    registered,
    basis,
    specific,
    ...(missingBefore ? { missingBefore } : {}),
    ...(missingBasis ? { missingBasis } : {}),
    ...(missingSpecific ? { missingSpecific } : {}),
    ...(missingCapital ? { missingCapital } : {}),
    ...(byCapital && capital !== null ? { capital } : {}),
  };
}
