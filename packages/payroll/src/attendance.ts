import type { Money } from "@niho-finance/ledger";
import minimumRates from "../data/2026/attendance-premiums.json";
import type { YearMonth } from "./month";
import { add, floorToYen, fromDecimalString, ratio } from "./rational";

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
  scheduledDays: number;
  attendedDays: number;
  absentDays: number;
  latenessMinutes: number;
  overtimeMinutes: number;
  holidayMinutes: number;
  nightMinutes: number;
  over60Minutes: number;
  averageWorkMinutes: number;
}

const MINUTES_PER_MONTH = 31 * 24 * 60;
const OVERTIME_LIMIT = 60 * 60;
const TABLES = [minimumRates];

export function attendanceMinutes(text: string): number | null {
  const normalized = text
    .normalize("NFKC")
    .trim()
    .replace(/\s*(?:時間|h)$/i, "")
    .trim();
  const clock = /^(\d{1,4}):([0-5]\d)$/.exec(normalized);
  if (clock) {
    const minutes = Number(clock[1]) * 60 + Number(clock[2]);
    return minutes <= MINUTES_PER_MONTH ? minutes : null;
  }
  if (!/^\d{1,4}(?:\.\d{1,6})?$/.test(normalized)) return null;
  const hours = fromDecimalString(normalized);
  const minutes = hours.num * 60n;
  if (minutes % hours.den !== 0n || minutes > BigInt(MINUTES_PER_MONTH) * hours.den) return null;
  return Number(minutes / hours.den);
}

export function attendanceProblems(input: AttendanceInput): string[] {
  const days = [input.scheduledDays, input.attendedDays, input.absentDays];
  const times = [
    input.latenessMinutes,
    input.overtimeMinutes,
    input.holidayMinutes,
    input.nightMinutes,
    input.over60Minutes,
    input.averageWorkMinutes,
  ];
  const errors: string[] = [];
  if (
    days.some((value) => !Number.isInteger(value) || value < 0 || value > 31) ||
    input.attendedDays + input.absentDays > input.scheduledDays
  ) {
    errors.push("所定労働日数の範囲で出勤・欠勤日数を入力してください");
  }
  if (
    (input.scheduledDays === 0 && input.absentDays > 0) ||
    times.some((value) => !Number.isInteger(value) || value < 0 || value > MINUTES_PER_MONTH) ||
    input.averageWorkMinutes === 0
  ) {
    errors.push("時刻は 6:30 の形などで入力し、月平均所定労働時間は 0 より大きくしてください");
  }
  if (input.over60Minutes !== Math.max(input.overtimeMinutes - OVERTIME_LIMIT, 0)) {
    errors.push("60 時間超の時間と時間外の合計を確かめてください");
  }
  return errors;
}

export function calculateAttendance(
  payMonth: YearMonth,
  input: AttendanceInput,
  monthlyWage: Money,
  fixedOvertime: Money,
) {
  const problems = attendanceProblems(input);
  if (problems.length) throw new RangeError(problems.join("。"));
  if (monthlyWage < 0n || fixedOvertime < 0n)
    throw new RangeError("割増の基礎と固定残業代は 0 円以上にしてください");
  const rates = TABLES.filter((table) => table.effectiveFrom <= payMonth).at(-1);
  if (!rates) throw new RangeError("支給月に有効な割増率がありません");
  const average = BigInt(input.averageWorkMinutes);
  const amount = (minutesAtRates: bigint) => {
    const cost = ratio(monthlyWage * minutesAtRates, average * 100n);
    return floorToYen(add(cost, ratio(1n, 2n)));
  };
  const overtime = amount(
    BigInt(input.overtimeMinutes - input.over60Minutes) * BigInt(rates.overtime) +
      BigInt(input.over60Minutes) * BigInt(rates.over60),
  );
  const holiday = amount(BigInt(input.holidayMinutes) * BigInt(rates.holiday));
  const night = amount(BigInt(input.nightMinutes) * BigInt(rates.night));
  const overtimeDifference = overtime > fixedOvertime ? overtime - fixedOvertime : 0n;
  const absence = input.scheduledDays
    ? ratio(monthlyWage * BigInt(input.absentDays), BigInt(input.scheduledDays))
    : ratio(0n);
  const late = ratio(monthlyWage * BigInt(input.latenessMinutes), average);
  return {
    rates,
    monthlyWage,
    averageWorkMinutes: input.averageWorkMinutes,
    fixedOvertime,
    overtime,
    overtimeDifference,
    holiday,
    night,
    premium: overtimeDifference + holiday + night,
    deduction: floorToYen(add(absence, late)),
  };
}
