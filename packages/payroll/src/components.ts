import {
  addDays,
  dateParts,
  lastDayOfMonth,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import { splitCommute, type Commuting } from "./commuting";
import type { WageSnapshot } from "./wage";
import type { AttendanceInput } from "./attendance";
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

export interface AllowanceAmount {
  id: string;
  name: string;
  kind: "payment" | "deduction";
  fixed: boolean;
  taxable: boolean;
  socialInsurance: boolean;
  employmentInsurance: boolean;
  amount: Money;
}

export interface PayrollBreakdown {
  basePay: Money;
  commutePay: Money;
  taxableCommute?: Money;
  taxablePay: Money;
  nonTaxablePay: Money;
  postTaxDeductions: Money;
  employmentWages: Money;
  socialRemuneration: Money;
  fixedRemuneration: Money;
  proration: Proration;
  allowances: AllowanceAmount[];
  attendanceNotes?: string[];
  attendance?: AttendanceInput;
  wage?: WageSnapshot;
}

export function payrollBreakdown(
  base: Money,
  commute: Money,
  allowances: readonly AllowanceAmount[],
  proration: Proration,
  wage?: WageSnapshot & { comparable: Money; comparableCommute: Money },
  commuting?: { paymentDate: CalendarDate; terms: Commuting },
): PayrollBreakdown {
  const basePay = wage ? base : prorate(base, proration);
  const commutePay = wage?.commuteDaily ? commute : prorate(commute, proration);
  const items = allowances.map((item) => ({
    ...item,
    amount: item.fixed ? prorate(item.amount, proration) : item.amount,
  }));
  const split = commuting && splitCommute(commutePay, commuting.paymentDate, commuting.terms);
  let taxablePay = basePay + (split?.taxable ?? 0n);
  let nonTaxablePay = split?.nonTaxable ?? commutePay;
  let postTaxDeductions = 0n;
  let employmentWages = basePay + commutePay;
  let socialRemuneration = basePay + commutePay;
  // The contracted monthly amounts identify fixed wage changes independently of proration.
  let fixedRemuneration = wage ? wage.comparable + wage.comparableCommute : base + commute;
  for (const [index, item] of items.entries()) {
    const direction = item.kind === "deduction" ? -1n : 1n;
    const amount = item.amount * direction;
    if (item.taxable) taxablePay += amount;
    else if (item.kind === "payment") nonTaxablePay += amount;
    else postTaxDeductions += item.amount;
    if (item.employmentInsurance) employmentWages += amount;
    if (item.socialInsurance) {
      socialRemuneration += amount;
      if (item.fixed) fixedRemuneration += allowances[index]!.amount * direction;
    }
  }
  return {
    basePay,
    commutePay,
    taxableCommute: split?.taxable ?? 0n,
    taxablePay,
    nonTaxablePay,
    postTaxDeductions,
    employmentWages,
    socialRemuneration,
    fixedRemuneration,
    proration,
    allowances: items,
  };
}
