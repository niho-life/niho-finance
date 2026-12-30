import type {
  loadOwnAttendance,
  listOwnMonth,
  previewAttendanceClosing,
  loadOvertimeLimits,
} from "@niho-finance/db";
import { duration } from "./time";
import type { CalendarDate } from "@niho-finance/ledger";
import { isYearMonth, monthOfWorkDate, workPeriod, type YearMonth } from "@niho-finance/payroll";

export type AttendanceMonth = Awaited<ReturnType<typeof listOwnMonth>>;
export type Closing = Awaited<ReturnType<typeof previewAttendanceClosing>>;
export type ClosingRow = Closing["employees"][number];
export type Overtime = Awaited<ReturnType<typeof loadOvertimeLimits>>[number];
export type AttendanceDay = Awaited<ReturnType<typeof loadOwnAttendance>>["records"][number];
export type Detail = ClosingRow["days"][number];

export function requestedMonth(value: unknown) {
  return isYearMonth(value) && value >= "0002-01" ? value : undefined;
}

export function monthSelection(value: unknown, today: CalendarDate, closingDay: number) {
  const current = monthOfWorkDate(today, closingDay);
  const requested = requestedMonth(value);
  const month = requested && requested <= current ? requested : current;
  return { current, month, period: workPeriod(month, closingDay), closingDay };
}

export function monthSummary(row: { days: AttendanceDay[] }, today: CalendarDate) {
  const days = row.days.filter((day) => day.workDate <= today).reverse();
  const summary = { days, attendance: 0, missing: 0, check: 0, pending: 0 };
  for (const day of days) {
    if (day.day.start) summary.attendance++;
    if (day.scheduled && !day.source && day.workDate < today) summary.missing++;
    const checking = day.problems.some(
      (problem) =>
        day.workDate < today ||
        (problem !== "missing_clock_out" && problem !== "missing_break_end"),
    );
    if (checking || (day.source && !day.day.start && !day.day.leave && day.scheduled))
      summary.check++;
    if (day.corrections.some((item) => item.status === "pending")) summary.pending++;
  }
  return summary;
}

export function totals(days: Detail[]) {
  return days.reduce(
    (sum, d) => ({
      workedMinutes: sum.workedMinutes + d.workedMinutes,
      withinMinutes: sum.withinMinutes + d.withinMinutes,
      overtimeMinutes: sum.overtimeMinutes + d.overtimeMinutes,
      holidayMinutes: sum.holidayMinutes + d.holidayMinutes,
      nightMinutes: sum.nightMinutes + d.nightMinutes,
      latenessMinutes: sum.latenessMinutes + d.latenessMinutes,
    }),
    {
      workedMinutes: 0,
      withinMinutes: 0,
      overtimeMinutes: 0,
      holidayMinutes: 0,
      nightMinutes: 0,
      latenessMinutes: 0,
    },
  );
}

export function overtimeLabel(limits: Overtime["limits"]) {
  const warning = limits.find((w) => w.state === "over") ?? limits[0];
  if (!warning) return "";
  const { kind, limit, months, state } = warning;
  const prefix = {
    monthly: "月",
    yearly: "年",
    combined: "休日込み月",
    average: months + "か月平均",
    monthsOver45: "45時間超",
  }[kind];
  const value =
    kind === "monthsOver45" ? limit + "回" : limit % 60 ? duration(limit) : limit / 60 + "時間";
  return prefix + " " + value + (state === "over" ? "を超過" : "に近い");
}

export type MonthSelection = ReturnType<typeof monthSelection>;
export type MonthQuery = { searchParams: Promise<{ month?: YearMonth }> };
