import { shiftYearMonth, yearMonthParts, type YearMonth } from "./month";

export interface OvertimeLimits {
  overtimeStartMonth: number;
  overtimeSpecialClause: boolean;
  overtimeMonthlyLimitMinutes: number;
  overtimeYearlyLimitMinutes: number;
}

export interface OvertimeMonth {
  month: YearMonth;
  overtimeMinutes: number;
  holidayMinutes: number;
}

export interface OvertimeWarning {
  kind: "monthly" | "yearly" | "monthsOver45" | "combined" | "average";
  state: "near" | "over";
  minutes: number;
  limit: number;
  months?: number;
}

export function overtimeYearStart(month: YearMonth, start: number) {
  return shiftYearMonth(month, -((yearMonthParts(month).month - start + 12) % 12));
}

export function overtimeLimits(
  month: YearMonth,
  history: readonly OvertimeMonth[],
  limits: OvertimeLimits,
) {
  const result: OvertimeWarning[] = [];
  const start = overtimeYearStart(month, limits.overtimeStartMonth);
  const year = history.filter((row) => row.month >= start && row.month <= month);
  const byMonth = new Map(history.map((row) => [row.month, row]));
  const current = byMonth.get(month)?.overtimeMinutes ?? 0;
  const check = (kind: OvertimeWarning["kind"], minutes: number, limit: number, months = 1) => {
    const over = kind === "combined" ? minutes >= limit : minutes > limit * months;
    if (over || minutes * 5 >= limit * months * 4)
      result.push({
        kind,
        state: over ? "over" : "near",
        minutes: minutes / months,
        limit,
        ...(months > 1 ? { months } : {}),
      });
  };
  check("monthly", current, limits.overtimeMonthlyLimitMinutes);
  check(
    "yearly",
    year.reduce((sum, row) => sum + row.overtimeMinutes, 0),
    limits.overtimeYearlyLimitMinutes,
  );
  if (limits.overtimeSpecialClause) {
    const count = year.filter((row) => row.overtimeMinutes > 2700).length;
    if (count >= 5)
      result.push({
        kind: "monthsOver45",
        state: count > 6 ? "over" : "near",
        minutes: count,
        limit: 6,
      });
  }
  let combined = 0;
  for (let months = 1; months <= 6; months++) {
    const row = byMonth.get(shiftYearMonth(month, 1 - months));
    combined += (row?.overtimeMinutes ?? 0) + (row?.holidayMinutes ?? 0);
    if (months === 1) check("combined", combined, 6000);
    else check("average", combined, 4800, months);
  }
  return result;
}
