import { addDays, dateParts, lastDayOfMonth, type CalendarDate } from "@niho-finance/ledger";

function monthOf(date: CalendarDate): { from: CalendarDate; to: CalendarDate } {
  const { year, month } = dateParts(date);
  const to = lastDayOfMonth(year, month);
  return { from: `${to.slice(0, 8)}01` as CalendarDate, to };
}

export function periodPresets(
  today: CalendarDate,
  fiscalYear: { startDate: CalendarDate; endDate: CalendarDate } | null,
) {
  const thisMonth = monthOf(today);
  const thisYear = fiscalYear ? { from: fiscalYear.startDate, to: fiscalYear.endDate } : null;
  const presets = {
    this_month: thisMonth,
    last_month: monthOf(addDays(thisMonth.from, -1)),
    this_year: thisYear,
  };
  return presets;
}
