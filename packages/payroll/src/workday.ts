import { addDays, dateParts, lastDayOfMonth, type CalendarDate } from "@niho-finance/ledger";
import { shiftYearMonth, yearMonthOf, yearMonthParts, type YearMonth } from "./month";

export type PunchKind = "clock_in" | "break_start" | "break_end" | "clock_out";
export type PunchState = "not_started" | "working" | "on_break" | "finished";
export const attendanceLeaves = [
  "absence",
  "paid_leave",
  "half_paid_leave",
  "special_leave",
  "compensatory_leave",
] as const;
export type AttendanceLeave = (typeof attendanceLeaves)[number];
export const attendanceDayTypes = ["workday", "day_off", "legal_holiday"] as const;
export type AttendanceDayType = (typeof attendanceDayTypes)[number];

export interface Workday {
  leaveMinutes?: number;
  leaveDayMinutes?: number;
  specialLeaveTypeId?: string;
  specialLeavePaid?: boolean;
  leave?: AttendanceLeave | null;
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
      if (day.leave && day.leave !== "half_paid_leave")
        throw new RangeError("休暇・欠勤の記録を修正してから出勤してください");
      return { ...day, start: time, end: null, breaks: [] };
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
  today?: Workday,
  kind?: PunchKind,
): CalendarDate {
  const date = new Date(at.getTime() + 9 * 60 * 60_000).toISOString().slice(0, 10) as CalendarDate;
  if (kind === "clock_in" || today?.start) return date;
  if (openDay?.start && !openDay.end && openDay.workDate === addDays(date, -1)) {
    const elapsed = at.getTime() - Date.parse(openDay.start);
    if (elapsed >= 0 && elapsed <= DAY_MS) return openDay.workDate;
  }
  return date;
}

export const minuteOf = (time: string) => new Date(time).setUTCSeconds(0, 0) / 60_000;

/** 拘束・各休憩の両端を分の境界まで切り下げてから差を取る。経過秒数の切り捨てや日別の丸めはしない。 */
export function workedMinutes(day: Workday) {
  const total = day.start && day.end ? minuteOf(day.end) - minuteOf(day.start) : 0;
  const rest = day.breaks.reduce(
    (sum, item) => sum + (item.end ? minuteOf(item.end) - minuteOf(item.start) : 0),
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
  | "future"
  | "leave_with_work";

export function dayProblems(day: Workday, context: { now: Date }): DayProblem[] {
  const problems = new Set<DayProblem>();
  const now = context.now.getTime();
  const start = day.start ? Date.parse(day.start) : null;
  const end = day.end ? Date.parse(day.end) : null;
  if (start !== null && day.leave && day.leave !== "half_paid_leave")
    problems.add("leave_with_work");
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
    // 休憩は労働時間の途中に与える（労働基準法 34 条）。始業・終業に接するものは数えない。
    const between = day.breaks.filter(
      (item) =>
        minuteOf(item.start) > minuteOf(day.start!) && minuteOf(item.end!) < minuteOf(day.end!),
    );
    if (workedMinutes({ ...day, breaks: between }).break < required)
      problems.add("insufficient_break");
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

/** 現行の祝日規則を各年に適用する。春分・秋分は 1980〜2099 年の略算。 */
function holidaysFor(year: number) {
  const date = (month: number, day: number) =>
    `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}` as CalendarDate;
  const monday = (month: number, week: number) =>
    date(month, 1 + ((8 - new Date(date(month, 1)).getUTCDay()) % 7) + 7 * (week - 1));
  const holidays = new Set([
    date(1, 1),
    monday(1, 2),
    date(2, 11),
    date(2, 23),
    date(4, 29),
    date(5, 3),
    date(5, 4),
    date(5, 5),
    monday(7, 3),
    date(8, 11),
    monday(9, 3),
    monday(10, 2),
    date(11, 3),
    date(11, 23),
  ]);
  if (year >= 1980 && year <= 2099) {
    // 1 日を 100 万単位に換算し、端数を切り捨てる。
    const years = year - 1980;
    const offset = 242194 * years - 1000000 * Math.trunc(years / 4);
    holidays.add(date(3, Math.trunc((20843100 + offset) / 1000000)));
    holidays.add(date(9, Math.trunc((23248800 + offset) / 1000000)));
  }
  const daysOff = new Set(holidays);
  for (const holiday of holidays) {
    const next = addDays(holiday, 1);
    if (holidays.has(addDays(holiday, 2))) daysOff.add(next);
    if (new Date(holiday).getUTCDay() === 0) {
      let substitute = next;
      while (holidays.has(substitute)) substitute = addDays(substitute, 1);
      daysOff.add(substitute);
    }
  }
  return daysOff;
}

const holidayCache = new Map<number, Set<CalendarDate>>();
export function isPublicHoliday(date: CalendarDate): boolean {
  const year = Number(date.slice(0, 4));
  if (!year) return false;
  let holidays = holidayCache.get(year);
  if (!holidays) {
    holidays = holidaysFor(year);
    holidayCache.set(year, holidays);
  }
  return holidays.has(date);
}

/** 支払日と同日の締切は支払日を使うため空欄にする。 */
export function wageCutoffForPayment(
  payment: CalendarDate,
  closingDay: number,
): CalendarDate | null {
  const month = yearMonthOf(payment);
  const cutoff = (period: YearMonth) => {
    const { year, month } = yearMonthParts(period);
    const last = lastDayOfMonth(year, month);
    return closingDay >= dateParts(last).day
      ? last
      : (`${period}-${String(closingDay).padStart(2, "0")}` as CalendarDate);
  };
  const current = cutoff(month);
  if (current === payment) return null;
  return current < payment ? current : cutoff(shiftYearMonth(month, -1));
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
