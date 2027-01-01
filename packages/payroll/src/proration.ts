import {
  addDays,
  dateParts,
  lastDayOfMonth,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import { yearMonthParts, type YearMonth } from "./month";
export const PRORATION_MODES = ["calendar", "workdays", "none"] as const;
export type ProrationMode = (typeof PRORATION_MODES)[number];

export const PRORATION_LABELS: Record<ProrationMode, string> = {
  calendar: "暦日",
  workdays: "所定労働日",
  none: "日割りしない",
};

export interface Proration {
  mode: ProrationMode;
  days: number;
  total: number;
}

export function prorationFor(
  month: YearMonth,
  hiredOn: CalendarDate | null,
  leftOn: CalendarDate | null,
  mode: ProrationMode,
  weekdays: readonly number[],
  daysOff: readonly number[] = [],
  extraWorkdays: readonly number[] = [],
): Proration {
  if (mode === "none") return { mode, days: 1, total: 1 };
  const { year, month: monthNumber } = yearMonthParts(month);
  const end = lastDayOfMonth(year, monthNumber);
  const lastDay = dateParts(end).day;
  let days = 0;
  let total = 0;
  for (let day = 1; day <= lastDay; day++) {
    const date = addDays(end, day - lastDay);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const scheduled =
      mode === "calendar" ||
      extraWorkdays.includes(day) ||
      (weekdays.includes(weekday) && !daysOff.includes(day));
    if (!scheduled) continue;
    total++;
    if ((!hiredOn || date >= hiredOn) && (!leftOn || date <= leftOn)) days++;
  }
  if (total === 0) throw new RangeError("所定労働日を 1 日以上にしてください");
  return { mode, days, total };
}

export function prorate(amount: Money, { days, total }: Proration): Money {
  return (amount * BigInt(days)) / BigInt(total);
}
