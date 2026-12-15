import { addDays, dateParts, lastDayOfMonth, parseCalendarDate, type CalendarDate } from "./date";
import type { FiscalYearPeriod } from "./fiscal-year";
import type { Money } from "./money";

export const TAXABLE_SALES_LIMIT = 10_000_000n;
export const SIMPLIFIED_TAX_SALES_LIMIT = 50_000_000n;

interface AssessmentYear extends FiscalYearPeriod {
  id: string;
  no: number;
}

export type AssessmentRange = FiscalYearPeriod & { yearId: string };

function shiftMonths(date: CalendarDate, months: number): CalendarDate {
  const { year, month, day } = dateParts(date);
  const index = year * 12 + month - 1 + months;
  const offset = ((index % 12) + 12) % 12;
  const targetYear = (index - offset) / 12;
  const targetMonth = offset + 1;
  const last = lastDayOfMonth(targetYear, targetMonth);
  if (day >= dateParts(last).day) return last;
  return parseCalendarDate(`${last.slice(0, 8)}${String(day).padStart(2, "0")}`);
}

function periodEnd(start: CalendarDate, months: number): CalendarDate {
  const anniversary = shiftMonths(start, months);
  return dateParts(anniversary).day < dateParts(start).day ? anniversary : addDays(anniversary, -1);
}

function periodMonths({ startDate, endDate }: FiscalYearPeriod): number {
  let months = 1;
  while (endDate > periodEnd(startDate, months)) months += 1;
  return months;
}

function selectSpecificPeriod(
  previous?: AssessmentYear,
  preceding?: AssessmentYear,
): AssessmentRange | null {
  if (!previous) return null;
  const short = previous.endDate < periodEnd(previous.startDate, 8);
  if (short && !preceding) return null;
  const source = short ? preceding! : previous;
  const halfYear = periodEnd(source.startDate, 6);
  return {
    yearId: source.id,
    startDate: source.startDate,
    endDate: source.endDate < halfYear ? source.endDate : halfYear,
  };
}

/** The statutory basis when two fiscal years back is shorter than a calendar year. */
export function consumptionTaxPeriods(target: AssessmentYear, years: readonly AssessmentYear[]) {
  const previous = years.find((year) => year.no === target.no - 1);
  const preceding = years.find((year) => year.no === target.no - 2);
  let basis: AssessmentYear[] = [];
  if (preceding) {
    if (preceding.endDate >= periodEnd(preceding.startDate, 12)) basis = [preceding];
    else {
      const from = addDays(shiftMonths(target.startDate, -24), -1);
      const until = addDays(shiftMonths(target.startDate, -12), -1);
      basis = years.filter(
        (year) => year.no < target.no && from <= year.startDate && year.startDate <= until,
      );
    }
  }
  return {
    basis: basis.map((year) => ({
      yearId: year.id,
      startDate: year.startDate,
      endDate: year.endDate,
    })),
    specific: selectSpecificPeriod(previous, preceding),
  };
}

export interface ConsumptionTaxAssessment {
  taxable: boolean;
  registered: boolean;
  basis: {
    ranges: AssessmentRange[];
    sales: Money;
    annualized: Money;
    months: number;
    exceedsLimit: boolean;
  } | null;
  specific: { range: AssessmentRange; sales: Money } | null;
}

export function assessConsumptionTax(
  periods: ReturnType<typeof consumptionTaxPeriods>,
  registered: boolean,
  salesOf: (range: AssessmentRange) => Money,
): ConsumptionTaxAssessment {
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
