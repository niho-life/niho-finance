import { addDays, type CalendarDate } from "@niho-finance/ledger";
import { shiftYearMonth, yearMonthOf, type YearMonth } from "./month";

/** 在職・退職 (22-payroll §12.3): who a run of a month includes, and the premium months leaving ends. */

/** 社会保険の資格喪失日 = 退職日の翌日. */
export function socialInsuranceLossDate(leftOn: CalendarDate): CalendarDate {
  return addDays(leftOn, 1);
}

/** 資格喪失月: the month of the 資格喪失日 (a month-end leaver's is the next month). */
export function lossMonthOf(leftOn: CalendarDate): YearMonth {
  return yearMonthOf(socialInsuranceLossDate(leftOn));
}

/**
 * Whether 社会保険料 are due for `premiumMonth` given the 退職日: premiums are due for the months
 * before the 資格喪失月 (so a month-end leaver owes the leaving month, a mid-month leaver does not).
 */
export function premiumDueForMonth(
  leftOn: CalendarDate | null,
  premiumMonth: YearMonth,
  insuredFrom: CalendarDate | null = null,
): boolean {
  if (leftOn === null) return true;
  const lossMonth = lossMonthOf(leftOn);
  return (
    premiumMonth < lossMonth ||
    (premiumMonth === lossMonth && insuredFrom !== null && yearMonthOf(insuredFrom) === lossMonth)
  );
}

/**
 * Whether a person is in the runs of `payMonth` (monthly and bonus): not after leaving, i.e. no
 * 退職日 or one in `payMonth` or later.
 */
export function employedInPayMonth(
  leftOn: CalendarDate | null,
  payMonth: YearMonth,
  hiredOn: CalendarDate | null = null,
): boolean {
  return (
    (!hiredOn || yearMonthOf(hiredOn) <= payMonth) && (!leftOn || yearMonthOf(leftOn) >= payMonth)
  );
}

/** Monthly pay only. CSV can supply the missing summary up to two months after leaving. */
export function monthlyPayStatus(
  leftOn: CalendarDate | null,
  payMonth: YearMonth,
  hiredOn: CalendarDate | null,
  attendance: "summary" | "csv" | null,
) {
  if (employedInPayMonth(leftOn, payMonth, hiredOn)) return "employed";
  if (!leftOn || yearMonthOf(leftOn) >= payMonth || (hiredOn && yearMonthOf(hiredOn) > payMonth))
    return null;
  if (
    attendance === "summary" ||
    (attendance === "csv" && yearMonthOf(leftOn) >= shiftYearMonth(payMonth, -2))
  )
    return "after_leave";
  return null;
}
