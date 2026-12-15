import { dateParts, parseCalendarDate, type CalendarDate } from "./date";
import type { FeeWithholdingKind } from "./master-data";
import type { Money } from "./money";

const threshold = 1_000_000n;
const divisor = 10_000n;

export function calculateFeeWithholding(kind: FeeWithholdingKind, base: Money): Money {
  if (base < 0n) throw new RangeError("The withholding base must be non-negative");
  if (kind === "judicial_scrivener") {
    return base <= 10_000n ? 0n : ((base - 10_000n) * 1021n) / divisor;
  }
  const standard = base <= threshold ? base : threshold;
  return (standard * 1021n + (base - standard) * 2042n) / divisor;
}

export const FEE_WITHHOLDING_CALENDAR_PREFIX = "fees.withholding.";

function dateOf(year: number, month: number, day: number): CalendarDate {
  return parseCalendarDate(
    `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  );
}

export function feeWithholdingDeadline(
  paidOn: CalendarDate,
  kind: FeeWithholdingKind,
  approved: boolean,
  headcount: number,
) {
  const { year, month } = dateParts(paidOn);
  const yearMonth = paidOn.slice(0, 7);
  if (!approved || headcount >= 10 || kind === "creative") {
    return {
      ruleKey: `${FEE_WITHHOLDING_CALENDAR_PREFIX}${yearMonth}`,
      title: `源泉所得税の納付（報酬・${year} 年 ${month} 月支払分）`,
      dueDate: month < 12 ? dateOf(year, month + 1, 10) : dateOf(year + 1, 1, 10),
    };
  }
  const firstHalf = month <= 6;
  return {
    ruleKey: `${FEE_WITHHOLDING_CALENDAR_PREFIX}${year}-${firstHalf ? "H1" : "H2"}`,
    title: `源泉所得税の納付（報酬・${year} 年 ${firstHalf ? "1〜6" : "7〜12"} 月支払分・納期の特例）`,
    dueDate: firstHalf ? dateOf(year, 7, 10) : dateOf(year + 1, 1, 20),
  };
}

/** Divide the invoice's taxable base across partial gross payments without losing rounding yen. */
export function feeWithholdingBaseForPayment(
  total: Money,
  base: Money,
  paidGross: Money,
  gross: Money,
) {
  if (base < 0n || base > total || paidGross < 0n || gross <= 0n || paidGross + gross > total) {
    throw new RangeError("The withholding allocation must be within the invoice total");
  }
  return ((paidGross + gross) * base) / total - (paidGross * base) / total;
}

export function feeWithholdingForPayment(input: {
  kind: FeeWithholdingKind;
  total: Money;
  base: Money;
  paidGross: Money;
  gross: Money;
  override: Money | null;
}) {
  const { kind, total, base, paidGross, gross, override } = input;
  return override === null
    ? calculateFeeWithholding(kind, feeWithholdingBaseForPayment(total, base, paidGross, gross))
    : feeWithholdingBaseForPayment(total, override, paidGross, gross);
}
