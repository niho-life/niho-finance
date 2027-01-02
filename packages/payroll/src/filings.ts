import {
  addDays,
  dateParts,
  lastDayOfMonth,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import { shiftYearMonth, yearMonthOf, yearMonthParts, type YearMonth } from "./month";
import { findKenpoTable, findPensionTable } from "./registry";
import { PayrollTableMissingError } from "./errors";
import { determineStandardRemuneration, type StandardRemuneration } from "./social-insurance";
import type { AttendanceInput } from "./attendance";

export const SHORT_TIME_CATEGORIES = ["regular", "partTime", "specified"] as const;
export type ShortTimeCategory = (typeof SHORT_TIME_CATEGORIES)[number];
export const SHORT_TIME_LABELS: Record<ShortTimeCategory, string> = {
  regular: "通常",
  partTime: "短時間就労者",
  specified: "特定適用事業所の短時間労働者",
};

export function paymentBasisDays(
  payType: "monthly" | "daily" | "hourly",
  calendarDays: number,
  attendance:
    | Pick<AttendanceInput, "scheduledDays" | "absentDays" | "attendedDays" | "paidLeaveDays">
    | undefined,
) {
  if (payType !== "monthly")
    return attendance ? attendance.attendedDays + attendance.paidLeaveDays : null;
  return attendance?.absentDays ? attendance.scheduledDays - attendance.absentDays : calendarDays;
}

/** Calendar days of the pay period that ends on `cutoff` (any closing day). */
export function periodCalendarDays(cutoff: CalendarDate) {
  const { year, month, day } = dateParts(cutoff);
  const last = dateParts(lastDayOfMonth(year, month)).day;
  if (day === last) return last;
  const before = yearMonthParts(shiftYearMonth(yearMonthOf(cutoff), -1));
  return dateParts(lastDayOfMonth(before.year, before.month)).day;
}

/**
 * Whether `hired` falls inside the pay period, after its first day. A period that is not known
 * (`cutoff` is null) may be the month of the payment or the one before.
 */
export function joinedPartway(hired: CalendarDate, month: YearMonth, cutoff: CalendarDate | null) {
  const { year, month: number } = yearMonthParts(month);
  const end = cutoff ?? lastDayOfMonth(year, number);
  const start = cutoff
    ? addDays(cutoff, 1 - periodCalendarDays(cutoff))
    : `${shiftYearMonth(month, -1)}-01`;
  return hired > start && hired <= end;
}

/** Each month is judged by the category the person had then (日本年金機構の事例集). */
const enoughDays = ({ baseDays, shortTime }: MonthlyRemuneration) =>
  baseDays !== null && baseDays >= (shortTime === "specified" ? 11 : 17);

const unsettled = ({ baseDays, prorated }: MonthlyRemuneration) =>
  baseDays === null || prorated === null;

export function assessRemuneration(rows: readonly MonthlyRemuneration[]) {
  // A month joined partway pays less than a month's worth, so it never counts.
  const months = rows.filter(({ prorated }) => !prorated);
  const baseDaysMissing = months.some(unsettled);
  let used = months.filter(enoughDays);
  if (used.length === 0)
    used = months.filter(
      ({ baseDays, shortTime }) => shortTime === "partTime" && baseDays !== null && baseDays >= 15,
    );
  const average =
    baseDaysMissing || !used.length
      ? null
      : used.reduce((sum, { total }) => sum + total, 0n) / BigInt(used.length);
  return {
    average,
    used: baseDaysMissing ? [] : used,
    baseDaysMissing,
    previous: !baseDaysMissing && !used.length,
  };
}

export function assessmentExclusion(
  year: number,
  insuredFrom: string | null,
  leftOn: string | null,
  revision: number | null,
  notice: number | null,
) {
  if (insuredFrom && insuredFrom >= `${year}-06-01`) return "6 月 1 日以後の資格取得";
  if (leftOn && leftOn <= `${year}-06-30`) return "6 月 30 日以前の退職";
  if (revision) return `${revision} 月の随時改定`;
  if (notice === 8 || notice === 9) return `${notice} 月の随時改定予定の申出`;
  return null;
}

export interface MonthlyRemuneration {
  month: YearMonth;
  fixed: Money | null;
  total: Money;
  baseDays: number | null;
  health: Money;
  pension: Money;
  /** Pays less than a month's worth because the person joined partway; `null` until confirmed. */
  prorated: boolean | null;
  /** Whether it is prorated is the person's own answer, so the correction asks it again. */
  joined?: boolean;
  shortTime?: ShortTimeCategory;
  corrected?: boolean;
  /** Offered when `baseDays` is unknown: right for a monthly salary without absences. */
  suggestedDays?: number | undefined;
}

export function filingGrade(effective: YearMonth, amount: Money, prefecture: string | null) {
  if (!prefecture) return null;
  try {
    return determineStandardRemuneration(
      {
        kenpo: findKenpoTable(effective, prefecture),
        pension: findPensionTable(effective),
      },
      amount,
    );
  } catch (error) {
    if (!(error instanceof PayrollTableMissingError)) throw error;
    return null;
  }
}

function gradeMovement(
  before: StandardRemuneration,
  after: StandardRemuneration,
  direction: bigint,
) {
  return (
    BigInt(after.health.grade - before.health.grade) * direction >= 2n ||
    BigInt(after.pension.grade - before.pension.grade) * direction >= 2n
  );
}

export function payRevisionCandidate(
  month: YearMonth,
  rows: readonly MonthlyRemuneration[],
  prefecture: string | null,
) {
  const [prior, first, middle, last] = [-3, -2, -1, 0].map((offset) =>
    rows.find((row) => row.month === shiftYearMonth(month, offset)),
  );
  if (
    !prior ||
    !first ||
    !middle ||
    !last ||
    first.fixed === null ||
    prior.fixed === null ||
    prior.fixed === first.fixed
  ) {
    return null;
  }
  if (
    [first, middle, last].some(
      (row) => row.prorated || (row.baseDays !== null && !enoughDays(row)),
    ) ||
    [middle, last].some(({ fixed }) => fixed !== first.fixed)
  )
    return null;
  const average = (first.total + middle.total + last.total) / 3n;
  const effective = shiftYearMonth(month, 1);
  const computed = filingGrade(effective, average, prefecture);
  const health = filingGrade(effective, first.health, prefecture);
  const pension = filingGrade(effective, first.pension, prefecture);
  if (!computed || !health || !pension || (first.health === 0n && first.pension === 0n))
    return null;
  const before = {
    health: first.health === 0n ? computed.health : health.health,
    pension: first.pension === 0n ? computed.pension : pension.pension,
  };
  if (!gradeMovement(before, computed, first.fixed > prior.fixed ? 1n : -1n)) return null;
  return {
    month,
    effective,
    average,
    before,
    computed,
    baseDaysMissing: [first, middle, last].some(unsettled),
    months: [first, middle, last],
  };
}
