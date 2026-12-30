import { addDays, type CalendarDate } from "@niho-finance/ledger";
import { attendanceProblems, type AttendanceInput } from "./attendance";
import { dayProblems, minuteOf, workDateOf, type AttendanceDayType, type Workday } from "./workday";

export interface AttendanceMonthDay {
  date: CalendarDate;
  day: Workday;
  type: AttendanceDayType;
  scheduledMinutes: number;
  employed: boolean;
  onLeave: boolean;
  recorded?: boolean;
  pending?: boolean;
}

export interface AttendanceMonthInput {
  period: { start: CalendarDate; end: CalendarDate };
  days: readonly AttendanceMonthDay[];
  weekStart: number;
  weeklyLimitMinutes: number;
  overtimeExempt: boolean;
  payType?: "monthly" | "daily" | "hourly";
  averageWorkMinutes: number;
  now: Date;
}

export function weekBeginning(date: CalendarDate, weekStart: number) {
  return addDays(date, -((new Date(date).getUTCDay() - weekStart + 7) % 7));
}

function detailFor(input: AttendanceMonthDay) {
  const { date, day, type, scheduledMinutes } = input;
  return {
    date,
    type,
    leave: day.leave ?? null,
    ...(day.leaveMinutes ? { leaveMinutes: day.leaveMinutes } : {}),
    ...(day.specialLeavePaid === false ? { specialLeavePaid: false } : {}),
    scheduledMinutes:
      type === "workday"
        ? Math.max(
            0,
            Math.trunc(scheduledMinutes / (day.leave === "half_paid_leave" ? 2 : 1)) -
              (day.leaveMinutes ?? 0),
          )
        : 0,
    workedMinutes: 0,
    holidayMinutes: 0,
    nightMinutes: 0,
    overtimeMinutes: 0,
    latenessMinutes: 0,
    withinMinutes: 0,
  };
}

type Detail = ReturnType<typeof detailFor>;

function allocate(day: Workday, origin: Detail, next?: Detail) {
  if (!day.start || !day.end) return;
  const midnight = minuteOf(`${origin.date}T00:00:00+09:00`);
  let start = minuteOf(day.start) - midnight;
  for (const item of [...day.breaks, { start: day.end, end: null }]) {
    const end = minuteOf(item.start) - midnight;
    for (const offset of [0, 1440]) {
      const from = Math.max(0, start - offset);
      const to = Math.min(1440, end - offset);
      if (to <= from) continue;
      const calendar = offset ? (next ?? origin) : origin;
      const target =
        calendar.type === "legal_holiday" || origin.type === "legal_holiday" ? calendar : origin;
      target.workedMinutes += to - from;
      if (calendar.type === "legal_holiday") target.holidayMinutes += to - from;
      target.nightMinutes +=
        Math.max(0, Math.min(300, to) - from) + Math.max(0, to - Math.max(1320, from));
    }
    if (item.end) start = minuteOf(item.end) - midnight;
  }
}

function countDays(
  summary: AttendanceInput & { workedDays: number },
  input: AttendanceMonthDay,
  detail: Detail,
) {
  const { day, employed, onLeave, recorded } = input;
  const worked = !!day.start || detail.workedMinutes > 0;
  if (day.start) summary.workedDays++;
  if (input.type !== "workday") return;
  summary.scheduledDays++;
  if (!employed) return;
  // Hours are taken in whole hours, which can exceed the scheduled day.
  const leaveMinutes = Math.min(day.leaveMinutes ?? 0, input.scheduledMinutes);
  summary.paidLeaveMinutes += leaveMinutes;
  const half = day.leave === "half_paid_leave";
  if (half) summary.paidLeaveDays += 0.5;
  if (worked) {
    summary.workedLeaveMinutes = (summary.workedLeaveMinutes ?? 0) + leaveMinutes;
    summary.attendedDays += half ? 0.5 : 1;
    detail.latenessMinutes = Math.max(
      0,
      detail.scheduledMinutes - (detail.workedMinutes - detail.holidayMinutes),
    );
  } else if (half) summary.absentDays += 0.5;
  else if (day.specialLeavePaid === false) summary.absentDays++;
  else if (day.leave === "paid_leave" || day.leave === "special_leave") summary.paidLeaveDays++;
  else if (day.leave === "absence" || day.leave === "compensatory_leave" || (onLeave && !recorded))
    summary.absentDays++;
}

const labels = {
  missing_clock_out: "退勤の記録がありません",
  missing_break_end: "休憩終了の記録がありません",
  insufficient_break: "休憩が不足しています",
  overlap: "時刻が重なっています",
  over_24_hours: "勤務が 24 時間を超えています",
  future: "未来の時刻があります",
  leave_with_work: "勤務と休暇の区分が重なっています",
};

export function calculateAttendanceMonth(input: AttendanceMonthInput) {
  const { period, weekStart, weeklyLimitMinutes, now } = input;
  const today = workDateOf(now);
  const ordered = [...input.days].sort((a, b) => a.date.localeCompare(b.date));
  const details = new Map(ordered.map((row) => [row.date, detailFor(row)]));
  const reasons: string[] = [];
  const warnings: string[] = [];
  const weeks = new Set<CalendarDate>();
  const holidays = new Set<CalendarDate>();
  const summary = {
    workedDays: 0,
    workedMinutes: 0,
    scheduledDays: 0,
    attendedDays: 0,
    absentDays: 0,
    paidLeaveDays: 0,
    paidLeaveMinutes: 0,
    workedLeaveMinutes: 0,
    withinMinutes: 0,
    latenessMinutes: 0,
    overtimeMinutes: 0,
    holidayMinutes: 0,
    nightMinutes: 0,
    scheduledOvertimeMinutes: 0,
    over60Minutes: 0,
    averageWorkMinutes: input.averageWorkMinutes,
  };
  for (const row of ordered) {
    const { date, day, type, employed, onLeave } = row;
    const inside = date >= period.start && date <= period.end;
    const week = weekBeginning(date, weekStart);
    if (type === "legal_holiday") holidays.add(week);
    const problems = dayProblems(day, { now });
    if (!problems.some((p) => p !== "insufficient_break"))
      allocate(day, details.get(date)!, details.get(addDays(date, 1)));
    if (!inside) continue;
    weeks.add(week);
    for (const problem of problems)
      (problem === "insufficient_break" ? warnings : reasons).push(`${date} ${labels[problem]}`);
    if (row.pending) reasons.push(`${date} 承認待ちの修正があります`);
    if (type !== "workday" && (day.leave || day.leaveMinutes))
      warnings.push(`${date} 労働日以外に休暇があります`);
    if (type === "workday" && !day.start && details.get(date)!.workedMinutes > 0) {
      warnings.push(`${date} 前日から続く勤務だけです`);
      if (day.leave && day.leave !== "half_paid_leave")
        reasons.push(`${date} 前日から続く勤務と休暇が重なっています`);
    } else if (
      type === "workday" &&
      employed &&
      !day.start &&
      !day.leave &&
      !(day.leaveMinutes && !details.get(date)!.scheduledMinutes)
    ) {
      if (row.recorded) reasons.push(`${date} 休暇・欠勤の区分がありません`);
      else if (!onLeave && date < today) reasons.push(`${date} 勤務の記録がありません`);
    }
  }
  for (const week of weeks)
    if (!holidays.has(week)) warnings.push(`${week} の週に法定休日がありません`);

  const days: Detail[] = [];
  let weekly = 0;

  for (const row of ordered) {
    const { date } = row;
    if (date === weekBeginning(date, weekStart)) weekly = 0;
    const detail = details.get(date)!;
    const normal = detail.workedMinutes - detail.holidayMinutes;
    const regular = Math.min(normal, 480);
    const weeklyExtra =
      Math.max(0, weekly + regular - weeklyLimitMinutes) - Math.max(0, weekly - weeklyLimitMinutes);
    weekly += regular;
    if (date < period.start || date > period.end) continue;
    days.push(detail);
    countDays(summary, row, detail);
    detail.overtimeMinutes = normal - regular + weeklyExtra;
    const extra = Math.max(0, normal - detail.scheduledMinutes);
    detail.withinMinutes = Math.max(0, extra - detail.overtimeMinutes);
    if (input.overtimeExempt && input.payType === "daily")
      summary.withinMinutes += extra + detail.holidayMinutes;
    else if (!input.overtimeExempt) {
      summary.withinMinutes += detail.withinMinutes;
      summary.scheduledOvertimeMinutes += Math.max(0, detail.overtimeMinutes - extra);
    }
    summary.workedMinutes += detail.workedMinutes;
    summary.holidayMinutes += detail.holidayMinutes;
    summary.nightMinutes += detail.nightMinutes;
    summary.overtimeMinutes += detail.overtimeMinutes;
    summary.latenessMinutes += detail.latenessMinutes;
  }
  if (input.overtimeExempt) {
    summary.overtimeMinutes = 0;
    summary.holidayMinutes = 0;
    summary.latenessMinutes = 0;
  }
  summary.over60Minutes = Math.max(0, summary.overtimeMinutes - 3600);
  reasons.push(...attendanceProblems(summary));
  return { summary, days, reasons, warnings };
}
