import { addDays, isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import {
  attendanceLeaves,
  type AttendanceLeave,
  type AttendanceDayType,
  type Workday,
  type PunchState,
  type PunchKind,
} from "@niho-finance/payroll";

export const leaveLabels: Record<AttendanceLeave, string> = {
  absence: "欠勤",
  paid_leave: "有給休暇",
  half_paid_leave: "半日有給休暇",
  special_leave: "特別休暇",
  compensatory_leave: "代休",
};
export const dayLabels: Record<AttendanceDayType, string> = {
  workday: "労働日",
  day_off: "休日",
  legal_holiday: "法定休日",
};
export const weekdays = ["日", "月", "火", "水", "木", "金", "土"];
export function shortDate(date: CalendarDate, weekday = false) {
  const label = `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`;
  return weekday ? `${label}（${weekdays[new Date(date).getUTCDay()]}）` : label;
}

export function duration(minutes: number) {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

export function inputTime(minutes: number) {
  return duration(minutes).padStart(5, "0");
}

export function localTime(iso: string) {
  return new Date(Date.parse(iso) + 9 * 3600000).toISOString().slice(11, 16);
}

export function timeLabel(iso: string | null, date?: CalendarDate) {
  if (!iso) return "—";
  const local = new Date(Date.parse(iso) + 9 * 3600000).toISOString();
  const prefix = date && local.slice(0, 10) > date ? "翌 " : "";
  return prefix + local.slice(11, 16).replace(/^0/, "");
}

export const punchLabels: Record<PunchKind, string> = {
  clock_in: "出勤",
  clock_out: "退勤",
  break_start: "休憩開始",
  break_end: "休憩終了",
};

export function clockLabel(clock: {
  state: PunchState;
  day: Workday;
  workDate: CalendarDate;
  previousOpen: boolean;
}) {
  const { state, day, workDate, previousOpen } = clock;
  const prefix = previousOpen ? shortDate(workDate) + " " : "";
  const start = timeLabel(day.start, workDate);
  switch (state) {
    case "not_started":
      return "未出勤";
    case "working":
      return `${prefix}${start} から勤務中`;
    case "on_break":
      return `${prefix}${timeLabel(day.breaks.at(-1)?.start ?? null, workDate)} から休憩中`;
    case "finished":
      return `${start} – ${timeLabel(day.end, workDate)}`;
  }
}

export function fieldText(value: FormDataEntryValue | null | undefined) {
  return typeof value === "string" ? value : "";
}

export function timeMinutes(value: string) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new RangeError("時刻を確認してください");
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

/** 出勤と同じ時刻の退勤は、24 時間の勤務として翌日にする。 */
export function endsNextDay(start: string, end: string) {
  return end !== "" && end <= start;
}

/** `working`: 勤務中の修正。退勤を空のままにでき、そのとき最後の休憩も終わりを空にできる。 */
export function workdayFromForm(date: CalendarDate, form: FormData, working = false): Workday {
  if (!isCalendarDate(date)) throw new RangeError("勤務日を確認してください");
  const leave = fieldText(form.get("leave")) as AttendanceLeave;
  if (leave && !attendanceLeaves.includes(leave))
    throw new RangeError("休暇・欠勤を選んでください");
  if (form.has("noWork"))
    return { start: null, end: null, breaks: [], ...(leave ? { leave } : {}) };
  if (leave && leave !== "half_paid_leave") throw new RangeError("勤務と休暇を確認してください");
  const start = fieldText(form.get("start"));
  const end = fieldText(form.get("end"));
  const starts = form.getAll("breakStart");
  const ends = form.getAll("breakEnd");
  if (starts.length !== ends.length) throw new RangeError("休憩の時刻を確認してください");
  const time = (value: string, next = value < start) => {
    timeMinutes(value);
    const day = next ? addDays(date, 1) : date;
    return new Date(`${day}T${value}:00+09:00`).toISOString();
  };
  const open = working && end === "";
  return {
    ...(leave ? { leave } : {}),
    start: time(start),
    end: open ? null : time(end, endsNextDay(start, end)),
    breaks: starts.map((from, index) => {
      const to = fieldText(ends[index]);
      return {
        start: time(fieldText(from)),
        end: open && to === "" && index === ends.length - 1 ? null : time(to),
      };
    }),
  };
}

export function readHours(form: FormData) {
  const selected = form.getAll("weekday").map(Number);
  return {
    startMinutes: timeMinutes(fieldText(form.get("start"))),
    endMinutes: timeMinutes(fieldText(form.get("end"))),
    breakMinutes: Number(form.get("break")),
    weekdays: selected,
  };
}
