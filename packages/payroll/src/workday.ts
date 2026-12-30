import { addDays, dateParts, lastDayOfMonth, type CalendarDate } from "@niho-finance/ledger";
import { shiftYearMonth, yearMonthOf, yearMonthParts, type YearMonth } from "./month";

export type PunchKind = "clock_in" | "break_start" | "break_end" | "clock_out";
export type PunchState = "not_started" | "working" | "on_break" | "finished";
export interface Workday {
  start: string | null;
  end: string | null;
  breaks: { start: string; end: string | null }[];
}

export function punchState(day: Workday): PunchState {
  if (!day.start) return "not_started";
  if (day.end) return "finished";
  return day.breaks.at(-1)?.end === null ? "on_break" : "working";
}

const allowed: Record<PunchState, readonly PunchKind[]> = {
  not_started: ["clock_in"],
  working: ["break_start", "clock_out"],
  on_break: ["break_end"],
  finished: [],
};

export function nextPunches(state: PunchState): readonly PunchKind[] {
  return allowed[state];
}

export function applyPunch(day: Workday, kind: PunchKind, at: Date): Workday {
  const state = punchState(day);
  if (!nextPunches(state).includes(kind)) {
    throw new RangeError(
      {
        not_started: "先に出勤を記録してください",
        working: "勤務中です。休憩開始か退勤を記録してください",
        on_break: "先に休憩終了を記録してください",
        finished: "退勤済みです。修正を申請してください",
      }[state],
    );
  }
  const last = day.breaks.at(-1);
  const previous = last?.end ?? last?.start ?? day.start;
  if (previous && at.getTime() < Date.parse(previous)) {
    throw new RangeError("前の打刻より早い時刻です。勤務を確認してください");
  }
  const time = at.toISOString();
  switch (kind) {
    case "clock_in":
      return { start: time, end: null, breaks: [] };
    case "clock_out":
      return { ...day, end: time };
    case "break_start":
      return { ...day, breaks: [...day.breaks, { start: time, end: null }] };
    case "break_end":
      return { ...day, breaks: [...day.breaks.slice(0, -1), { start: last!.start, end: time }] };
  }
}

const DAY_MS = 24 * 60 * 60_000;

export function workDateOf(
  at: Date,
  openDay?: (Workday & { workDate: CalendarDate }) | null,
): CalendarDate {
  const date = new Date(at.getTime() + 9 * 60 * 60_000).toISOString().slice(0, 10) as CalendarDate;
  if (openDay?.start && !openDay.end && openDay.workDate === addDays(date, -1)) {
    const elapsed = at.getTime() - Date.parse(openDay.start);
    if (elapsed >= 0 && elapsed <= DAY_MS) return openDay.workDate;
  }
  return date;
}

/** 拘束・各休憩の両端を分の境界まで切り下げてから差を取る。経過秒数の切り捨てや日別の丸めはしない。 */
export function workedMinutes(day: Workday) {
  const minute = (time: string) => new Date(time).setUTCSeconds(0, 0) / 60_000;
  const total = day.start && day.end ? minute(day.end) - minute(day.start) : 0;
  const rest = day.breaks.reduce(
    (sum, item) => sum + (item.end ? minute(item.end) - minute(item.start) : 0),
    0,
  );
  return { total, break: rest, worked: total - rest };
}

export type DayProblem =
  | "missing_clock_out"
  | "missing_break_end"
  | "insufficient_break"
  | "overlap"
  | "over_24_hours"
  | "future";

export function dayProblems(day: Workday, context: { now: Date }): DayProblem[] {
  const problems = new Set<DayProblem>();
  const now = context.now.getTime();
  const start = day.start ? Date.parse(day.start) : null;
  const end = day.end ? Date.parse(day.end) : null;
  if (start !== null && end === null) problems.add("missing_clock_out");
  if (start === null && (end !== null || day.breaks.length)) problems.add("overlap");
  if (start !== null && end !== null && end < start) problems.add("overlap");
  if (start !== null && (end ?? now) - start > DAY_MS) problems.add("over_24_hours");
  if ((start ?? 0) > now || (end ?? 0) > now) problems.add("future");
  let previous = start;
  for (const item of day.breaks) {
    const from = Date.parse(item.start);
    const to = item.end ? Date.parse(item.end) : null;
    if (to === null) problems.add("missing_break_end");
    if (
      previous === null ||
      from < previous ||
      (to !== null && to < from) ||
      (end !== null && (from > end || to === null || to > end))
    )
      problems.add("overlap");
    if (from > now || (to ?? 0) > now) problems.add("future");
    previous = to;
  }
  if (end !== null && !problems.has("overlap")) {
    const minutes = workedMinutes(day);
    const required = minutes.worked > 480 ? 60 : minutes.worked > 360 ? 45 : 0;
    if (minutes.break < required) problems.add("insufficient_break");
  }
  return [...problems];
}

function checkClosingDay(day: number) {
  if (day !== 31 && (!Number.isInteger(day) || day < 1 || day > 28)) {
    throw new RangeError("締め日は 1〜28 日か月末を選んでください");
  }
}

export function workPeriod(month: YearMonth, closingDay: number) {
  checkClosingDay(closingDay);
  const { year, month: number } = yearMonthParts(month);
  if (closingDay === 31)
    return { start: `${month}-01` as CalendarDate, end: lastDayOfMonth(year, number) };
  const day = String(closingDay).padStart(2, "0");
  return {
    start: addDays(`${shiftYearMonth(month, -1)}-01`, closingDay),
    end: `${month}-${day}` as CalendarDate,
  };
}

export function monthOfWorkDate(date: CalendarDate, closingDay: number): YearMonth {
  checkClosingDay(closingDay);
  const month = yearMonthOf(date);
  return dateParts(date).day > closingDay ? shiftYearMonth(month, 1) : month;
}

// 内閣府「国民の祝日について」の暦。振替休日・祝日に挟まれた休日も含む。
const holidaysByYear: Record<string, readonly string[]> = {
  "2026": [
    "01-01",
    "01-12",
    "02-11",
    "02-23",
    "03-20",
    "04-29",
    "05-03",
    "05-04",
    "05-05",
    "05-06",
    "07-20",
    "08-11",
    "09-21",
    "09-22",
    "09-23",
    "10-12",
    "11-03",
    "11-23",
  ],
  "2027": [
    "01-01",
    "01-11",
    "02-11",
    "02-23",
    "03-21",
    "03-22",
    "04-29",
    "05-03",
    "05-04",
    "05-05",
    "07-19",
    "08-11",
    "09-20",
    "09-23",
    "10-11",
    "11-03",
    "11-23",
  ],
  "2028": [
    "01-01",
    "01-10",
    "02-11",
    "02-23",
    "03-20",
    "04-29",
    "05-03",
    "05-04",
    "05-05",
    "07-17",
    "08-11",
    "09-18",
    "09-22",
    "10-09",
    "11-03",
    "11-23",
  ],
};

export function isPublicHoliday(date: CalendarDate): boolean {
  const dates = holidaysByYear[date.slice(0, 4)];
  if (!dates) throw new RangeError("祝日の暦を更新してください");
  return dates.includes(date.slice(5));
}

export function isScheduledDay(
  date: CalendarDate,
  terms: {
    weekdays: readonly number[];
    legalHoliday: number;
    publicHolidaysOff: boolean;
  },
  holidays: readonly CalendarDate[],
) {
  const weekday = new Date(date).getUTCDay();
  return (
    terms.weekdays.includes(weekday) &&
    weekday !== terms.legalHoliday &&
    !holidays.includes(date) &&
    !(terms.publicHolidaysOff && isPublicHoliday(date))
  );
}
