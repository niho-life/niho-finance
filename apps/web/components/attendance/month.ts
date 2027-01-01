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

export function returnedCorrection(row: AttendanceDay) {
  const latest = row.corrections[0];
  return latest?.status === "returned" && latest.dayRevision === row.revision ? latest : undefined;
}

export function requestedMonth(value: unknown) {
  return isYearMonth(value) && value >= "0002-01" ? value : undefined;
}

export function monthSelection(value: unknown, today: CalendarDate, closingDay: number) {
  const current = monthOfWorkDate(today, closingDay);
  const requested = requestedMonth(value);
  const month = requested && requested <= current ? requested : current;
  return { current, month, period: workPeriod(month, closingDay), closingDay };
}

export function overtimeDetail(warning: Overtime["limits"][number]) {
  const { kind, minutes, months, state } = warning;
  const period = {
    monthly: "今月の時間外",
    yearly: "年の累計",
    combined: "今月の法定休日込み",
    average: `直近${months}か月の平均`,
    monthsOver45: "年の45時間超",
  }[kind];
  const total = Math.ceil(minutes);
  const value =
    kind === "monthsOver45"
      ? `${total}回`
      : `${Math.floor(total / 60)}時間${total % 60 ? (total % 60) + "分" : ""}`;
  return `${period} ${value} · ${state === "over" ? "超過" : "上限に近い"}`;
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
