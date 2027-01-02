import type { Money } from "@niho-finance/ledger";
import { findAttendancePremiumTable } from "./attendance-premiums";
import type { YearMonth } from "./month";
import type { WageTerms } from "./wage";
import { add, mul, floorToYen, fromDecimalString, ratio } from "./rational";

export const ATTENDANCE_COLUMNS = [
  "従業員",
  "所定労働日数",
  "出勤日数",
  "欠勤日数",
  "遅刻早退（時間）",
  "時間外（時間）",
  "法定休日（時間）",
  "深夜（時間）",
  "60時間超（時間）",
  "月平均所定労働（時間）",
] as const;

export interface AttendanceInput {
  workedMinutes: number | null;
  workedDays?: number | null;
  paidLeaveDays: number;
  paidLeaveMinutes: number;
  workedLeaveMinutes?: number;
  withinMinutes: number;
  scheduledDays: number;
  attendedDays: number;
  absentDays: number;
  latenessMinutes: number;
  overtimeMinutes: number;
  scheduledOvertimeMinutes?: number;
  holidayMinutes: number;
  nightMinutes: number;
  over60Minutes: number;
  averageWorkMinutes: number;
}

export const MINUTES_PER_MONTH = 31 * 24 * 60;
const OVERTIME_LIMIT = 60 * 60;

export type TimeFormat = "decimal" | "clock" | "minutes";

export function attendanceNumber(text: string) {
  return text
    .normalize("NFKC")
    .trim()
    .replace(/(?<![\d,.])\d{1,3}(?:,\d{3})+(?![\d,])/g, (group) => group.replaceAll(",", ""));
}

export function attendanceDays(text: string): number | null {
  const value = attendanceNumber(text).replace(/\s*日$/, "");
  if (!value) return 0;
  if (!/^\d+(?:\.[05])?$/.test(value) || Number(value) > 31) return null;
  return Number(value);
}

export function attendanceMinutes(text: string, format: TimeFormat = "decimal"): number | null {
  const value = attendanceNumber(text);
  if (/^[-ー—]?$/.test(value)) return 0;
  const clock = /^(\d+):([0-5]\d)$/.exec(value);
  const units = /^(\d+)\s*時間\s*([0-5]?\d)\s*分$/.exec(value);
  const minutes = /^(\d+)\s*分$/.exec(value);
  const hours = /^(\d+(?:\.\d+)?)\s*(?:時間|h)$/i.exec(value);
  const pair = clock ?? units;
  let result: number;
  if (pair) result = Number(pair[1]) * 60 + Number(pair[2]);
  else if (minutes) result = Number(minutes[1]);
  else if (!hours && format === "minutes") result = /^\d+$/.test(value) ? Number(value) : NaN;
  else if (!hours && format === "clock") {
    const parts = /^(\d+)(?:\.([0-5]\d))?$/.exec(value);
    result = parts ? Number(parts[1]) * 60 + Number(parts[2] ?? 0) : NaN;
  } else {
    const decimal = hours?.[1] ?? value;
    if (!/^\d+(?:\.\d+)?$/.test(decimal) || decimal.length > 100) return null;
    const { num, den } = fromDecimalString(decimal);
    if (num * 60n > BigInt(MINUTES_PER_MONTH) * den) return null;
    result = Number((num * 60n + den / 2n) / den);
  }
  return result <= MINUTES_PER_MONTH ? result : null;
}

export function attendanceClock(minutes: number | null) {
  return minutes === null || minutes < 0
    ? "要確認"
    : `${(minutes - (minutes % 60)) / 60}:${String(minutes % 60).padStart(2, "0")}`;
}

export function attendanceNotices(input: AttendanceInput): string[] {
  const missing = input.scheduledDays - input.attendedDays - input.absentDays - input.paidLeaveDays;
  return missing > 0
    ? [`出勤・欠勤・有休の合計が、所定労働日数より ${missing} 日少なくなっています`]
    : [];
}

// Moving the cutoff from the first to the last can span two months less one day.
export const MAX_CLOSING_DAYS = 61;
export function attendanceDayLimit(input?: AttendanceInput) {
  return input?.workedDays === undefined || input.workedDays === null ? 31 : MAX_CLOSING_DAYS;
}

export function attendanceProblems(input: AttendanceInput): string[] {
  const limit = attendanceDayLimit(input);
  const {
    scheduledDays,
    attendedDays,
    absentDays,
    paidLeaveDays,
    workedMinutes,
    withinMinutes,
    overtimeMinutes,
    holidayMinutes,
    nightMinutes,
    averageWorkMinutes,
  } = input;
  const errors: string[] = [];
  if (
    [scheduledDays, attendedDays, absentDays, paidLeaveDays].some(
      (n) => !Number.isInteger(n * 2) || n < 0 || n > limit,
    )
  )
    errors.push(`日数は 0〜${limit} 日の範囲で半日単位で入力してください`);
  if (
    input.workedDays !== undefined &&
    input.workedDays !== null &&
    (!Number.isInteger(input.workedDays) || input.workedDays < 0 || input.workedDays > limit)
  )
    errors.push(`勤務日数は 0〜${limit} 日の整数で入力してください`);
  if (absentDays > scheduledDays) errors.push("欠勤日数を所定労働日数以下にしてください");
  if (attendedDays + absentDays + paidLeaveDays > limit)
    errors.push(`出勤・欠勤・有休の合計を ${limit} 日以下にしてください`);
  if (
    [
      workedMinutes ?? 0,
      withinMinutes,
      overtimeMinutes,
      input.scheduledOvertimeMinutes ?? 0,
      holidayMinutes,
      nightMinutes,
      input.latenessMinutes,
      input.paidLeaveMinutes,
      input.workedLeaveMinutes ?? 0,
      input.over60Minutes,
      averageWorkMinutes,
    ].some((n) => !Number.isInteger(n) || n < 0 || n > limit * 1440)
  )
    errors.push(`時間は 0〜${limit * 24} 時間の範囲で入力してください`);
  if (averageWorkMinutes === 0) errors.push("月平均所定労働時間は 0 より大きくしてください");
  if (workedMinutes !== null && workedMinutes < withinMinutes + overtimeMinutes + holidayMinutes)
    errors.push("総労働時間が、残業と法定休日の合計より短くなっています");
  if (workedMinutes !== null && nightMinutes > workedMinutes)
    errors.push("深夜の時間を総労働時間以下にしてください");
  if ((input.workedLeaveMinutes ?? 0) > input.paidLeaveMinutes)
    errors.push("出勤日の有休時間を確認してください");
  if ((input.scheduledOvertimeMinutes ?? 0) > overtimeMinutes)
    errors.push("所定内の時間外を時間外の合計以下にしてください");
  if (input.over60Minutes !== Math.max(overtimeMinutes - OVERTIME_LIMIT, 0))
    errors.push("60 時間超の時間と時間外の合計を確かめてください");
  return errors;
}

export function calculateAttendance(
  payMonth: YearMonth,
  input: AttendanceInput,
  monthlyWage: Money,
  fixedOvertime: Money,
  wage?: WageTerms,
  deductionBasis = monthlyWage,
) {
  const problems = attendanceProblems(input);
  if (problems.length) throw new RangeError(problems.join("。"));
  if (monthlyWage < 0n || fixedOvertime < 0n)
    throw new RangeError("割増の基礎と固定残業代は 0 円以上にしてください");
  const rates = findAttendancePremiumTable(payMonth);
  const average = BigInt(input.averageWorkMinutes);
  const perMinute = ratio(monthlyWage, average);
  const unit = wage
    ? ratio(wage.unitPay, BigInt(wage.payType === "hourly" ? 60 : wage.dailyWorkMinutes))
    : ratio(0n);
  const basis = add(perMinute, unit);
  const amount = (minutesAtRates: bigint) => {
    const cost = mul(basis, ratio(minutesAtRates, 100n));
    return floorToYen(add(cost, ratio(1n, 2n)));
  };
  const within = wage?.payType === "hourly" ? 0n : amount(BigInt(input.withinMinutes) * 100n);
  const alreadyPaid = wage?.payType === "hourly" ? 0 : (input.scheduledOvertimeMinutes ?? 0);
  const overtime = amount(
    BigInt(input.overtimeMinutes - input.over60Minutes) * BigInt(rates.overtime) +
      BigInt(input.over60Minutes) * BigInt(rates.over60) -
      BigInt(alreadyPaid) * 100n,
  );
  const holiday = amount(BigInt(input.holidayMinutes) * BigInt(rates.holiday));
  const night = amount(BigInt(input.nightMinutes) * BigInt(rates.night));
  const overtimeDifference = overtime > fixedOvertime ? overtime - fixedOvertime : 0n;
  const absence = input.scheduledDays
    ? ratio(deductionBasis * BigInt(input.absentDays * 2), BigInt(input.scheduledDays * 2))
    : ratio(0n);
  const late = ratio(deductionBasis * BigInt(input.latenessMinutes), average);
  return {
    rates,
    monthlyWage,
    averageWorkMinutes: input.averageWorkMinutes,
    fixedOvertime,
    within,
    overtime,
    overtimeDifference,
    holiday,
    night,
    premium: within + overtimeDifference + holiday + night,
    deduction: wage
      ? wage.payType === "daily"
        ? floorToYen(mul(unit, ratio(BigInt(input.latenessMinutes))))
        : 0n
      : floorToYen(add(absence, late)),
  };
}
