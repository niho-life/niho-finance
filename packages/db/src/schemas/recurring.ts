import {
  isRecurringMonth,
  parseYenInput,
  type Money,
  type RecurringMonth,
} from "@niho-finance/ledger";
import { z } from "zod";

import {
  requiredText,
  optionalText,
  requiredDate,
  optionalDate,
  integerInRange,
  optionalIntegerInRange,
  idField,
  optionalIdField,
  booleanField,
  enumField,
  type Conversion,
  fromText,
  ok,
  problem,
} from "../schema-fields";
import { optionalTaxCategoryCodeField } from "./fields";
// ---------------------------------------------------------------------------
// Recurring items (定期取引, 21-cashflow §2)
// ---------------------------------------------------------------------------

/** 入金 / 出金: the screens take a positive amount; the row stores it signed (deposits positive). */
export const RECURRING_DIRECTIONS = ["deposit", "withdrawal"] as const;
export type RecurringDirection = (typeof RECURRING_DIRECTIONS)[number];

/** 毎月 / 毎年 */
export const RECURRING_FREQUENCIES = ["monthly", "yearly"] as const;
export type RecurringFrequencyValue = (typeof RECURRING_FREQUENCIES)[number];

/** 1〜999,999,999,999 円 (21 §2). */
export const RECURRING_AMOUNT_MAX: Money = 999_999_999_999n;

function recurringAmountField(label: string) {
  return fromText(label, (text): Conversion<Money> => {
    if (text === "") return problem(`${label}を入力してください`);
    const amount = parseYenInput(text);
    if (amount === null) return problem(`${label}は円の整数で入力してください`);
    if (amount <= 0n) return problem(`${label}は 1 円以上にしてください`);
    if (amount > RECURRING_AMOUNT_MAX) {
      return problem(`${label}は 999,999,999,999 円以下にしてください`);
    }
    return ok(amount);
  });
}

const recurringFields = {
  name: requiredText("名前", 60),
  direction: enumField("入出金", RECURRING_DIRECTIONS),
  /** Positive; the direction gives the sign. */
  amount: recurringAmountField("金額"),
  frequency: enumField("周期", RECURRING_FREQUENCIES),
  /** Required for yearly items (the repository checks the pair); dropped for monthly ones. */
  monthOfYear: optionalIntegerInRange("月", 1, 12),
  /** 31 = 末日. */
  dayOfMonth: integerInRange("日", 1, 31),
  startDate: requiredDate("開始日"),
  endDate: optionalDate("終了日"),
  walletId: idField("口座"),
  accountId: idField("科目"),
  /**
   * 振替 (21 §10.1): the other wallet, chosen in the 科目 select's 「口座（振替）」 group; the
   * repository keeps `accountId` on that wallet's account. `null` for 収入 / 支出.
   */
  transferWalletId: optionalIdField("相手の口座"),
  partnerId: optionalIdField("取引先"),
  /** Defaults to the wallet's default segment when left out on create. */
  segmentId: optionalIdField("セグメント"),
  taxCategoryCode: optionalTaxCategoryCodeField("税区分"),
  note: optionalText("メモ", 500),
};

/** A 振替 takes its account from the other wallet; anything else needs 科目. */
export const recurringItemCreateSchema = z
  .object({
    ...recurringFields,
    accountId: optionalIdField("科目"),
    paidByPayroll: booleanField("給与で払う").optional(),
  })
  .superRefine((value, ctx) => {
    if (value.transferWalletId === null && value.accountId === null) {
      ctx.addIssue({ code: "custom", path: ["accountId"], message: "科目を選んでください" });
    }
  });
export type RecurringItemCreateInput = z.input<typeof recurringItemCreateSchema>;

/** A partial update: a missing key leaves the column as is (無効にする / 有効にする included). */
export const recurringItemUpdateSchema = z.object({
  name: recurringFields.name.optional(),
  direction: recurringFields.direction.optional(),
  amount: recurringFields.amount.optional(),
  frequency: recurringFields.frequency.optional(),
  monthOfYear: recurringFields.monthOfYear.optional(),
  dayOfMonth: recurringFields.dayOfMonth.optional(),
  startDate: recurringFields.startDate.optional(),
  endDate: recurringFields.endDate.optional(),
  walletId: recurringFields.walletId.optional(),
  accountId: recurringFields.accountId.optional(),
  /** `null` turns a 振替 back into 収入 / 支出; a new 科目 alone does the same. */
  transferWalletId: recurringFields.transferWalletId.optional(),
  partnerId: recurringFields.partnerId.optional(),
  segmentId: recurringFields.segmentId.optional(),
  taxCategoryCode: recurringFields.taxCategoryCode.optional(),
  note: recurringFields.note.optional(),
  paidByPayroll: booleanField("給与で払う").optional(),
  isActive: booleanField("状態").optional(),
});
export type RecurringItemUpdateInput = z.input<typeof recurringItemUpdateSchema>;

/** 登録 of one occurrence (21 §10.5): the item, the month (`YYYY-MM`) and the positive amount. */
export const recurringPostSchema = z.object({
  recurringItemId: idField("定期取引"),
  month: fromText("月", (text): Conversion<RecurringMonth> => {
    if (!isRecurringMonth(text)) return problem("月は 2026-12 の形にしてください");
    return ok(text);
  }),
  /** 1〜999,999,999,999 円; the entry's type gives the sign. */
  amount: recurringAmountField("金額"),
});
export type RecurringPostInput = z.input<typeof recurringPostSchema>;
