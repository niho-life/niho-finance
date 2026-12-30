import { addMonthsClamped, dateParts, type CalendarDate } from "./date";
import type { Money } from "./money";
import { getTaxCategory } from "./tax-categories";
import type { SimpleEntryContext } from "./simple-entry";
import { LedgerValidationError } from "./errors";
import type { RecurringMonth } from "./recurring";

export interface ExpenseScheduleInput {
  startMonth: RecurringMonth;
  months: number;
  taxTiming?: "monthly" | "at_payment" | undefined;
}

export function prepaidPaymentDetail<
  T extends {
    accountId: string;
    taxCategoryCode: string;
    amount: Money;
    schedule?: ExpenseScheduleInput | undefined;
  },
>(detail: T, date: CalendarDate, context: SimpleEntryContext) {
  if (!detail.schedule) return detail;
  const { startMonth, months, taxTiming } = detail.schedule;
  const category = getTaxCategory(detail.taxCategoryCode);
  if (
    context.accounts.get(detail.accountId)?.kind !== "expense" ||
    !category ||
    category.direction === "sales" ||
    detail.amount <= 0n
  )
    throw new LedgerValidationError([
      { code: "ACCOUNT_NOT_ALLOWED", message: "按分する費用の行を確認してください" },
    ]);
  if (startMonth < date.slice(0, 7))
    throw new LedgerValidationError([
      { code: "INVALID_DATE", message: "開始月は支出月以降にしてください" },
    ]);
  const atPayment = category.kind === "taxable" && taxTiming === "at_payment";
  const code = prepaidAssetCode(date, `${startMonth}-01`, months, atPayment);
  const asset = [...context.accounts.values()].find((account) => account.code === code);
  if (!asset)
    throw new LedgerValidationError([
      { code: "STANDARD_ACCOUNT_MISSING", message: "前払費用の勘定科目を確認してください" },
    ]);
  return {
    ...detail,
    accountId: asset.id,
    subAccountId: null,
    taxCategoryCode: atPayment ? detail.taxCategoryCode : "na",
  };
}

export interface ExpensePeriod {
  startMonth: CalendarDate;
  months: number;
  amount: Money;
}

export function expenseAllocation(period: ExpensePeriod, date: CalendarDate, posted: Money) {
  const start = dateParts(period.startMonth);
  const end = dateParts(date);
  const elapsed = Math.max(
    0,
    Math.min(period.months, (end.year - start.year) * 12 + end.month - start.month + 1),
  );
  const cumulative = (period.amount * BigInt(elapsed)) / BigInt(period.months);
  return {
    elapsed,
    endMonth: addMonthsClamped(period.startMonth, period.months - 1).slice(0, 7),
    cumulative,
    amount: cumulative - posted,
  };
}

export function prepaidAssetCode(
  payment: CalendarDate,
  startMonth: CalendarDate,
  months: number,
  atPayment: boolean,
) {
  const end = addMonthsClamped(startMonth, months - 1);
  return atPayment || end.slice(0, 7) > addMonthsClamped(payment, 11).slice(0, 7) ? "1800" : "1300";
}

export function prepaidTransfer(
  period: ExpensePeriod,
  date: CalendarDate,
  posted: Money,
  short: Money,
) {
  const next = expenseAllocation(period, addMonthsClamped(date, 12), posted).amount;
  return next > short ? next - short : 0n;
}
