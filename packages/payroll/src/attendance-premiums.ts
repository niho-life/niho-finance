import attendance2023 from "./attendance-premiums.json";
import { PayrollTableMissingError } from "./errors";
import { versions, select, checkMonth } from "./table-versions";
import type { YearMonth } from "./month";
import { readHeader, readYearMonth, fail } from "./table-reader";
import type { AttendancePremiumTable } from "./tables";

export function parseAttendancePremiumTable(json: unknown): AttendancePremiumTable {
  const { context, object, header } = readHeader(
    json,
    "attendance-premiums",
    ["overtime", "over60", "holiday", "night"],
    readYearMonth,
  );
  const rate = (key: "overtime" | "over60" | "holiday" | "night", minimum: number) => {
    const value = object[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
      fail(context, key, `must be a whole percentage of at least ${minimum}`);
    }
    return value;
  };
  const overtime = rate("overtime", 125);
  return {
    ...header,
    overtime,
    over60: rate("over60", Math.max(150, overtime)),
    holiday: rate("holiday", 135),
    night: rate("night", 25),
  };
}

export const ATTENDANCE_TABLES = versions([parseAttendancePremiumTable(attendance2023)]);

/** Statutory overtime, holiday and night premiums in effect in the pay month. */
export function findAttendancePremiumTable(payMonth: YearMonth) {
  checkMonth(payMonth);
  const table = select(ATTENDANCE_TABLES, payMonth);
  if (table) return table;
  throw new PayrollTableMissingError(
    "attendance-premiums",
    payMonth,
    `${payMonth} の勤怠の割増率の表が登録されていません`,
  );
}
