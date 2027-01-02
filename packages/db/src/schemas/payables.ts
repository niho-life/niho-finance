import {
  FEE_WITHHOLDING_KINDS,
  INVOICE_ROUNDINGS,
  paymentTermsProblem,
  type PaymentTerms,
} from "@niho-finance/ledger";
import { z } from "zod";

import {
  requiredText,
  optionalText,
  requiredDate,
  optionalDate,
  positiveYen,
  optionalIntegerInRange,
  idField,
  optionalIdField,
} from "../schema-fields";
import { lenient, filterId, filterPage } from "../audit-filter";
import {
  taxCategoryCodeField,
  optionalPositiveYen,
  optionalNonNegativeYen,
  optionalEnumField,
} from "./fields";
// ---------------------------------------------------------------------------
// 支払 (25-payables §3, §4, §6, §7)
// ---------------------------------------------------------------------------

/**
 * 未払として登録 (25 §4.1, §7.1). One expense line: the amount is tax-inclusive. Empty 支払期日 →
 * the default of the partner's payment terms; empty セグメント → the partner's, else the account's
 * default, else 共通; empty 摘要 → 「請求書 <取引先>」.
 */
export const payableFeeSettingsSchema = z.object({
  kind: z.enum(["none", "unknown", ...FEE_WITHHOLDING_KINDS]),
  baseAmount: optionalNonNegativeYen("源泉徴収の対象額"),
  overrideTax: optionalNonNegativeYen("請求書の源泉所得税"),
  reason: optionalText("理由", 500),
  specialDue: z.boolean().default(false),
});
export type PayableFeeSettingsInput = z.input<typeof payableFeeSettingsSchema>;

const payableLineFields = {
  accountId: idField("科目"),
  taxCategoryCode: taxCategoryCodeField("税区分"),
  segmentId: optionalIdField("セグメント"),
};
const payableLineSchema = z.object({
  ...payableLineFields,
  amount: positiveYen("金額"),
  description: optionalText("摘要", 200),
  withholding: z.boolean().default(false),
});
const payableHeaderSchema = z.object({
  isIndividual: z.boolean().optional(),
  externalNumber: optionalText("先方番号", 100).optional(),
  externalIssuer: optionalText("採番者", 200).optional(),
  duplicateReason: optionalText("別取引として記録する理由", 300).optional(),
  documentId: idField("証憑"),
  partnerId: idField("取引先"),
  invoiceDate: requiredDate("請求書の日付"),
  dueDate: optionalDate("支払期日"),
  amount: positiveYen("金額"),
  description: optionalText("摘要", 200),
  /** 支払元の予定 */
  walletId: optionalIdField("支払元の予定"),
  withholding: payableFeeSettingsSchema.optional(),
});
export const payableRegisterSchema = z
  .union([
    payableHeaderSchema.extend({ ...payableLineFields, lines: z.never().optional() }),
    payableHeaderSchema.extend({ lines: z.array(payableLineSchema).min(1).max(20) }),
  ])
  .superRefine((data, ctx) => {
    if (!data.lines) return;
    const difference = data.amount - data.lines.reduce((sum, line) => sum + line.amount, 0n);
    if (difference !== 0n)
      ctx.addIssue({
        code: "custom",
        path: ["amount"],
        message: `請求額と内訳の差額は ${difference.toLocaleString("ja-JP")} 円です。金額を合わせてください`,
      });
  });
export type PayableRegisterInput = z.input<typeof payableRegisterSchema>;

/** 期日・支払元を変える (25 §4.3). A missing key is left as it is; empty clears it. */
export const payableUpdateSchema = z.object({
  dueDate: optionalDate("支払期日").optional(),
  walletId: optionalIdField("支払元の予定").optional(),
});
export type PayableUpdateInput = z.input<typeof payableUpdateSchema>;

/**
 * 支払の登録 (25 §4.2). With a statement line (`walletTransactionId`, a pending outflow of the chosen
 * wallet) the date, the wallet and the amount are the line's.
 */
export const payablePaymentSchema = z.object({
  paidOn: requiredDate("支払日"),
  walletId: idField("口座"),
  amount: positiveYen("出金額"),
  walletTransactionId: optionalIdField("明細"),
  grossPayment: optionalPositiveYen("差し引く前に支払う額").optional(),
});
export type PayablePaymentInput = z.input<typeof payablePaymentSchema>;

/** 支払の取消 (25 §4.3): the payment's entry and the reason. */
export const cancelPayablePaymentSchema = z.object({
  entryId: idField("支払"),
  reason: requiredText("理由", 500),
});
export type CancelPayablePaymentInput = z.input<typeof cancelPayablePaymentSchema>;

/** 登録の取消 (25 §4.3). */
export const cancelPayableSchema = z.object({ reason: requiredText("理由", 500) });
export type CancelPayableInput = z.input<typeof cancelPayableSchema>;

const PAYMENT_TERM_FIELDS = ["closingDay", "dueMonths", "dueDay"] as const;

function checkPaymentTerms(
  value: Record<keyof PaymentTerms, number | null>,
  ctx: z.RefinementCtx,
  billing = false,
) {
  const path = (field: keyof PaymentTerms) =>
    billing ? "billing" + field.charAt(0).toUpperCase() + field.slice(1) : field;
  const missing = PAYMENT_TERM_FIELDS.filter((field) => value[field] === null);
  if (missing.length === PAYMENT_TERM_FIELDS.length) return;
  const [first] = missing;
  if (first) {
    ctx.addIssue({
      code: "custom",
      message:
        "締め日・何か月後・支払日の 3 つを入力してください（支払条件をなくすときは 3 つとも空にします）",
      path: [path(first)],
    });
    return;
  }
  const problem = paymentTermsProblem({
    closingDay: value.closingDay ?? 0,
    dueMonths: value.dueMonths ?? 0,
    dueDay: value.dueDay ?? 0,
  });
  if (problem) ctx.addIssue({ code: "custom", message: problem, path: [path("dueDay")] });
}

/**
 * 支払条件 of a partner (25 §3): 締め日・何か月後・支払日 (31 = 末日), all three or none (none clears
 * them). Parsed into `terms` (`null` = no terms).
 */
export const partnerPaymentTermsSchema = z
  .object({
    partnerId: idField("取引先"),
    closingDay: optionalIntegerInRange("締め日", 1, 31),
    dueMonths: optionalIntegerInRange("何か月後", 0, 3),
    dueDay: optionalIntegerInRange("支払日", 1, 31),
  })
  .superRefine((value, ctx) => checkPaymentTerms(value, ctx))
  .transform((value): { partnerId: string; terms: PaymentTerms | null } => ({
    partnerId: value.partnerId,
    terms:
      value.closingDay === null || value.dueMonths === null || value.dueDay === null
        ? null
        : { closingDay: value.closingDay, dueMonths: value.dueMonths, dueDay: value.dueDay },
  }));
export const billingSettingsSchema = z
  .object({
    billingClosingDay: optionalIntegerInRange("締め日", 1, 31),
    billingDueMonths: optionalIntegerInRange("何か月後", 0, 3),
    billingDueDay: optionalIntegerInRange("支払日", 1, 31),
    invoiceRounding: optionalEnumField("端数処理", INVOICE_ROUNDINGS),
  })
  .superRefine((value, ctx) =>
    checkPaymentTerms(
      {
        closingDay: value.billingClosingDay,
        dueMonths: value.billingDueMonths,
        dueDay: value.billingDueDay,
      },
      ctx,
      true,
    ),
  );
export type BillingSettingsInput = z.input<typeof billingSettingsSchema>;

export type PartnerPaymentTermsInput = z.input<typeof partnerPaymentTermsSchema>;

/** 状態 of the list: 未払 (default: 未払・一部支払) / 支払済み / すべて (取消 too; never void documents). */
export const PAYABLE_STATUS_FILTERS = ["open", "paid", "all"] as const;
export type PayableStatusFilter = (typeof PAYABLE_STATUS_FILTERS)[number];

/** 並び: 期日順 (default) / 取引先別. */
export const PAYABLE_VIEWS = ["due", "partner"] as const;
export type PayableView = (typeof PAYABLE_VIEWS)[number];

/** `/payables?status&partner&view&q&page` (25 §6). */
export const payablesFilterSchema = z.object({
  status: lenient<PayableStatusFilter>(z.enum(PAYABLE_STATUS_FILTERS), "open"),
  partner: filterId,
  view: lenient<PayableView>(z.enum(PAYABLE_VIEWS), "due"),
  /** 取引先名・ファイル名・メモ, partial match. */
  q: lenient<string | null>(z.string().trim().min(1).max(100), null),
  page: filterPage,
});
export type PayablesFilter = z.output<typeof payablesFilterSchema>;
