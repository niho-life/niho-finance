import type { listOwnMonth } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { isYearMonth, monthOfWorkDate, workPeriod, type YearMonth } from "@niho-finance/payroll";

export type AttendanceMonth = Awaited<ReturnType<typeof listOwnMonth>>;
export type AttendanceDay = AttendanceMonth["days"][number];

export function requestedMonth(value: unknown) {
  return isYearMonth(value) && value >= "0002-01" ? value : undefined;
}

export function monthSelection(value: unknown, today: CalendarDate, closingDay: number) {
  const current = monthOfWorkDate(today, closingDay);
  const requested = requestedMonth(value);
  const month = requested && requested <= current ? requested : current;
  return { current, month, period: workPeriod(month, closingDay), closingDay };
}

export function monthSummary(row: AttendanceMonth, today: CalendarDate) {
  const days = row.days.filter((day) => day.workDate <= today).reverse();
  const summary = { days, worked: 0, attendance: 0, missing: 0, check: 0, pending: 0 };
  for (const day of days) {
    if (day.day.start) summary.attendance++;
    summary.worked += day.minutes?.worked ?? 0;
    if (day.scheduled && !day.source && day.workDate < today) summary.missing++;
    const checking = day.problems.some(
      (problem) =>
        day.workDate < today ||
        (problem !== "missing_clock_out" && problem !== "missing_break_end"),
    );
    if (checking) summary.check++;
    if (day.corrections.some((item) => item.status === "pending")) summary.pending++;
  }
  return summary;
}

export type MonthSelection = ReturnType<typeof monthSelection>;
export type MonthQuery = { searchParams: Promise<{ month?: YearMonth }> };
