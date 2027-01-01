import { addMonthsClamped, dateParts, lastDayOfMonth, type CalendarDate } from "./date";
import type { Money } from "./money";
import { taxCategoryCodeOn } from "./food-tax";
import { getTaxCategory } from "./tax-categories";
import { resolveTaxRule } from "./tax";
import {
  splitTaxInclusive,
  type SplitTaxOptions,
  type TaxSplit,
  type SimpleEntryContext,
} from "./simple-entry";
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

/**
 * Keeps each month's rounding when several months share an entry. The consumption tax is summed with
 * the rate and the creditable share of the entry's date, so months under another rule get their own.
 * A saved 1% is 8% in the months outside its period (02 §3).
 */
export function expenseTaxGroups(
  period: ExpensePeriod,
  date: CalendarDate,
  previous: number,
  code: string,
  options: SplitTaxOptions & { exempt?: boolean },
) {
  const { elapsed, cumulative } = expenseAllocation(period, date, 0n);
  const groups: { date: CalendarDate; taxCategoryCode: string; splits: TaxSplit[] }[] = [];
  const rules = [...options.taxRules];
  if (getTaxCategory(code)?.kind !== "taxable") {
    const amount = cumulative - (period.amount * BigInt(previous)) / BigInt(period.months);
    if (amount > 0n)
      groups.push({
        date,
        taxCategoryCode: code,
        splits: [splitTaxInclusive(amount, code, date, options)],
      });
    return groups;
  }
  let lastRule = "";
  for (let month = previous; month < elapsed; month++) {
    const { year, month: monthNumber } = dateParts(addMonthsClamped(period.startMonth, month));
    const end = lastDayOfMonth(year, monthNumber);
    const amount =
      (period.amount * BigInt(month + 1)) / BigInt(period.months) -
      (period.amount * BigInt(month)) / BigInt(period.months);
    const taxCategoryCode = taxCategoryCodeOn(code, { date: end, origin: "saved" });
    const split = splitTaxInclusive(amount, taxCategoryCode, end, { ...options, taxRules: rules });
    const rule = options.exempt ? undefined : resolveTaxRule(taxCategoryCode, end, rules);
    const key = `${taxCategoryCode}/${rule ? `${rule.ratePercent}/${rule.deductiblePercent ?? 100}` : ""}`;
    if (key !== lastRule || !groups.length) groups.push({ date: end, taxCategoryCode, splits: [] });
    const group = groups.at(-1)!;
    group.date = end;
    if (amount > 0n) group.splits.push(split);
    lastRule = key;
  }
  const payable = groups.filter((group) => group.splits.length);
  if (payable.length) payable.at(-1)!.date = date;
  return payable;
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
