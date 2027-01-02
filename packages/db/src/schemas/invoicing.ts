import { INVOICE_STATUS_FILTERS, type InvoiceStatusFilter } from "../invoice-types";
import {
  BANK_ACCOUNT_TYPES,
  INVOICE_DOC_TYPES,
  isRecurringMonth,
  isSalesTaxCategoryCode,
  parseQuantity,
  parseUnitPrice,
  RECEIPT_PROVISO_MAX,
  RECIPIENT_CONTACT_NAME_MAX,
  RECURRING_INVOICE_FREQUENCIES,
  recurringInvoiceDueRuleProblem,
  type BankAccountType,
  type CalendarDate,
  type Money,
  type RecurringMonth,
  type SalesTaxCategoryCode,
} from "@niho-finance/ledger";
import { z } from "zod";

import {
  requiredText,
  optionalText,
  requiredDate,
  optionalDate,
  positiveYen,
  integerInRange,
  idField,
  optionalIdField,
  booleanField,
  enumField,
  type Conversion,
  asText,
  fromText,
  ok,
  orNull,
  problem,
  toHalfWidthDigits,
} from "../schema-fields";
import { lenient, filterId, filterPage } from "../audit-filter";
import { optionalPositiveYen } from "./fields";
import { mailRecipientsField, mailCcField } from "./mail";
export { INVOICE_STATUS_FILTERS, type InvoiceStatusFilter } from "../invoice-types";
// ---------------------------------------------------------------------------
// 請求 (18-invoicing §3, §8–§10, §12)
// ---------------------------------------------------------------------------

/** 数量: above 0 with at most 2 decimals → hundredths (`1.5` → `150n`), never floating point. */
const invoiceQuantityField = fromText("数量", (text): Conversion<bigint> => {
  const value = parseQuantity(text);
  return value === null
    ? problem("数量は 0 より大きい数（小数 2 桁まで）にしてください")
    : ok(value);
});

/** 税区分 of a line: one of the sales categories (課税売上 10% / 8% 軽減 / 非課税 / 不課税 / 輸出免税). */
const salesTaxCategoryField = fromText("税区分", (text): Conversion<SalesTaxCategoryCode> =>
  isSalesTaxCategoryCode(text) ? ok(text) : problem("税区分は売上の税区分から選んでください"),
);

const recipientContactNameField = z
  .string({ error: "担当者名の形式が正しくありません" })
  .refine(
    (value) => !value.includes("\0") && !/[\r\n\u2028\u2029]/u.test(value),
    "担当者名は1行で入力してください",
  )
  .trim()
  .max(RECIPIENT_CONTACT_NAME_MAX, {
    error: `担当者名は ${RECIPIENT_CONTACT_NAME_MAX} 文字以内にしてください`,
  })
  .transform((value) => value || null)
  .nullish();

/** The longest 件名・品名・備考 of an invoice; a recurring invoice's draft is held to them too (18 §14.3). */
export const INVOICE_TEXT_MAX = { title: 200, lineName: 200, note: 1000 } as const;

/** A line of a document (18 §3.1). The amount is computed by the repository, never sent. */
export const invoiceLineSchema = z.object({
  /** 取引年月日; empty → the issue date. */
  date: optionalDate("日付"),
  name: requiredText("品名", INVOICE_TEXT_MAX.lineName),
  quantity: invoiceQuantityField,
  unit: optionalText("単位", 20),
  /** Negative for a discount. */
  unitPrice: fromText("単価", (text) => {
    const price = parseUnitPrice(text);
    return price === null ? problem("単価は小数 2 桁までで入力してください") : ok(price);
  }),
  taxCategoryCode: salesTaxCategoryField,
});
export const invoiceItemSchema = invoiceLineSchema
  .pick({ name: true, unit: true, taxCategoryCode: true })
  .extend({
    code: optionalText("コード", 30).refine(
      (code) => !code || /^[A-Za-z0-9_-]+$/.test(code),
      "コードは半角英数字・-・_で入力してください",
    ),
    unitPrice: z.preprocess(
      asText,
      z.union([z.literal("").transform(() => null), invoiceLineSchema.shape.unitPrice]),
    ),
    pricesIncludeTax: z.boolean().nullish(),
    isActive: z.boolean().default(true),
  })
  .refine((v) => v.unitPrice === null || typeof v.pricesIncludeTax === "boolean", {
    path: ["pricesIncludeTax"],
    message: "単価の税を選んでください",
  })
  .transform((v) => ({
    ...v,
    unitPrice: v.unitPrice?.toString() ?? null,
    pricesIncludeTax: v.unitPrice === null ? null : v.pricesIncludeTax!,
  }));
export type { InvoiceItemValues } from "../invoice-types";

export type InvoiceLineFormInput = z.input<typeof invoiceLineSchema>;
export type ParsedInvoiceLine = z.output<typeof invoiceLineSchema>;

const invoiceTextLineSchema = z.object({
  kind: z.literal("text"),
  date: optionalDate("日付"),
  name: requiredText("品名", INVOICE_TEXT_MAX.lineName),
});

/** A document line, including print-only text. Existing callers without `kind` remain amount rows. */
export type InvoiceDocumentLineFormInput =
  | (InvoiceLineFormInput & { kind?: "amount"; orderLineId?: string })
  | z.input<typeof invoiceTextLineSchema>;
export type ParsedInvoiceDocumentLine =
  | (ParsedInvoiceLine & { kind: "amount"; orderLineId?: string })
  | z.output<typeof invoiceTextLineSchema>;
export const invoiceDocumentLineSchema: z.ZodType<
  ParsedInvoiceDocumentLine,
  InvoiceDocumentLineFormInput
> = z.preprocess(
  (value) =>
    value && typeof value === "object" && !Array.isArray(value) && !("kind" in value)
      ? { ...value, kind: "amount" }
      : value,
  z.discriminatedUnion("kind", [
    invoiceLineSchema.extend({
      kind: z.literal("amount"),
      orderLineId: z.string().min(1).optional(),
    }),
    invoiceTextLineSchema,
  ]),
);

export const invoiceRecipientHonorificSchema = z.enum(["company", "individual", "none"]).optional();
export const invoicePaymentMethodSchema = z
  .union([z.enum(["bank_transfer", "direct_debit", "card", "cash"]), z.literal("")])
  .transform((value) => (value === "" ? null : value))
  .nullish();
const invoiceIssuerContactNameField = optionalText("自社担当", RECIPIENT_CONTACT_NAME_MAX);
const invoiceInternalMemoField = optionalText("社内メモ", INVOICE_TEXT_MAX.note);

/** A new invoice or template must have at least one payment method (18 §22). */
export const invoicePaymentMethodsSchema = z
  .array(z.enum(["bank_transfer", "card", "direct_debit"]))
  .min(1, { error: "お支払い方法を 1 つ以上選んでください" })
  .transform((methods) => [...new Set(methods)]);

/** The body of a draft, shared by the new and the edit forms (18 §8). */
const invoiceDraftFields = {
  advance: z.boolean().optional(),
  advances: z
    .array(
      z.object({
        invoiceId: idField("前受金"),
        amount: positiveYen("充当額"),
        number: z.string().optional(),
        name: z.string().optional(),
      }),
    )
    .max(100)
    .optional(),
  paymentMethods: invoicePaymentMethodsSchema.optional(),
  partnerId: idField("取引先"),
  recipientContactName: recipientContactNameField,
  recipientHonorific: invoiceRecipientHonorificSchema,
  title: optionalText("件名", INVOICE_TEXT_MAX.title),
  issueDate: requiredDate("発行日"),
  revenueDate: optionalDate("売上の計上日").optional(),
  /** 支払期限 (請求書) / 有効期限 (見積書); a delivery note has none. */
  dueDate: optionalDate("期限"),
  /** Unit prices include the tax (税込) instead of excluding it (税抜). */
  deliveryDate: optionalDate("納品日").optional(),
  deliveryDeadline: optionalDate("納品期限").optional(),
  deliveryPlace: optionalText("納品場所", 200).optional(),
  pricesIncludeTax: booleanField("単価の税"),
  note: optionalText("備考", INVOICE_TEXT_MAX.note),
  paymentMethod: invoicePaymentMethodSchema,
  issuerContactName: invoiceIssuerContactNameField,
  internalMemo: invoiceInternalMemoField,
  /** 請求書 only; empty → the default (4040 or 4000). */
  revenueAccountId: optionalIdField("売上の科目"),
  /** 請求書 only; empty → the account's, then the partner's default, then 受託 or 共通. */
  segmentId: optionalIdField("セグメント"),
  lines: z
    .array(invoiceDocumentLineSchema, { error: "行の形式が正しくありません" })
    .min(1, { error: "行は 1 行以上にしてください" })
    .max(100, { error: "行は 100 行までにしてください" }),
};

function checkDueDate(
  value: { issueDate: CalendarDate; dueDate: CalendarDate | null },
  ctx: z.RefinementCtx,
): void {
  if (value.dueDate !== null && value.dueDate < value.issueDate) {
    ctx.addIssue({ code: "custom", path: ["dueDate"], message: "期限は発行日以後にしてください" });
  }
}

/** 新規 / 変換 / 複製 (18 §8). `sourceInvoiceId` is set by a conversion (`from`) only. */
export const invoiceDraftSchema = z
  .object({
    docType: enumField("種別", INVOICE_DOC_TYPES),
    ...invoiceDraftFields,
    sourceInvoiceId: optionalIdField("変換元"),
    dealOrderId: optionalIdField("受注").optional(),
  })
  .superRefine((value, ctx) => {
    if (value.docType !== "invoice" && value.revenueDate) {
      ctx.addIssue({
        code: "custom",
        path: ["revenueDate"],
        message: "売上の計上日は請求書に指定してください",
      });
    }
    if (value.docType !== "payment_notice") checkDueDate(value, ctx);
  });
export type InvoiceDraftInput = z.input<typeof invoiceDraftSchema>;
export type ParsedInvoiceDraft = z.output<typeof invoiceDraftSchema>;

/** 編集 of a draft: the type and the conversion source never change (extra keys are ignored). */
export const invoiceDraftUpdateSchema = z.object(invoiceDraftFields);
export type InvoiceDraftUpdateInput = z.input<typeof invoiceDraftUpdateSchema>;
export type ParsedInvoiceDraftUpdate = z.output<typeof invoiceDraftUpdateSchema>;

/** 送付済みにする (18 §9.3): where it was sent (an email address or a note), optional. */
export const invoiceSendSchema = z.object({
  sentTo: optionalText("宛先", 200),
  /** Set when the document went out by mail (18 §11): a paid one may then be sent again. */
  mailSubject: optionalText("件名", 200),
});
export type InvoiceSendInput = z.input<typeof invoiceSendSchema>;

/** メールで送付 (18 §11): the recipients, the subject and the plain-text body; the PDF is attached. */
export const invoiceMailSchema = z.object({
  to: mailRecipientsField,
  cc: mailCcField,
  subject: requiredText("件名", 200),
  text: requiredText("本文", 5000),
});
export type InvoiceMailInput = z.input<typeof invoiceMailSchema>;

/** 無効にする (18 §9.3): the reason is stored on the document and on the reversal. */
export const invoiceVoidSchema = z.object({ reason: requiredText("理由", 500) });
export type InvoiceVoidInput = z.input<typeof invoiceVoidSchema>;

/**
 * 入金の登録 (18 §5.2, §9.4). With a statement line (`walletTransactionId`) the date, the wallet and
 * the amount are the line's. `fee` is the transfer fee the customer deducted (empty or 0 → 0).
 */
export const advanceApplicationSchema = z.object({
  advanceInvoiceId: idField("前受金"),
  paidOn: requiredDate("充当日"),
  amount: positiveYen("充当額"),
});
export const advanceRefundSchema = z.object({
  paidOn: requiredDate("返金日"),
  amount: positiveYen("返金額"),
  walletId: idField("口座"),
  memo: optionalText("メモ", 200).optional(),
});
export const invoicePaymentSchema = z.object({
  paidOn: requiredDate("入金日"),
  walletId: idField("口座"),
  amount: positiveYen("入金額"),
  fee: optionalPositiveYen("振込手数料").transform((fee): Money => fee ?? 0n),
  walletTransactionId: optionalIdField("明細"),
});
export type InvoicePaymentInput = z.input<typeof invoicePaymentSchema>;
export type ParsedInvoicePayment = z.output<typeof invoicePaymentSchema>;

/** 入金の取消 (18 §9.4). */
export const cancelInvoicePaymentSchema = z.object({
  paymentId: idField("入金"),
  reason: requiredText("理由", 500),
});
export type CancelInvoicePaymentInput = z.input<typeof cancelInvoicePaymentSchema>;

const bankAccountTypeField = orNull(
  z.preprocess(
    (value) => (value === "" || value === undefined || value === null ? null : asText(value)),
    z.enum(BANK_ACCOUNT_TYPES, { error: "種別を選んでください" }).nullable(),
  ),
);

/** 口座番号: digits only after full-width digits are made half-width; empty → `null`. */
const bankAccountNumberField = orNull(
  fromText("口座番号", (text): Conversion<string | null> => {
    const digits = toHalfWidthDigits(text);
    if (digits === "") return ok(null);
    return /^\d{1,20}$/.test(digits) ? ok(digits) : problem("口座番号は数字にしてください");
  }),
);

/** 振込先 printed on invoices (`Company.bankAccountForInvoice`, 18 §10). Every item is optional. */
export interface InvoiceBankAccount {
  bankName: string | null;
  branchName: string | null;
  accountType: BankAccountType | null;
  accountNumber: string | null;
  /** 口座名義 (カナ) */
  accountHolder: string | null;
  /** 補足, e.g. 振込手数料は貴社にてご負担ください */
  note: string | null;
}

/** 請求の設定 (18 §10). All items empty → no bank account (`null`). */
export const invoiceSettingsSchema = z
  .object({
    bankName: optionalText("銀行名", 100),
    branchName: optionalText("支店名", 100),
    accountType: bankAccountTypeField,
    accountNumber: bankAccountNumberField,
    accountHolder: optionalText("口座名義", 100),
    note: optionalText("補足", 200),
  })
  .transform((value): InvoiceBankAccount | null =>
    Object.values(value).every((item) => item === null) ? null : value,
  );
export type InvoiceSettingsInput = z.input<typeof invoiceSettingsSchema>;

/** 種別 of the list: すべて (default) / 請求書 / 見積書 / 納品書. */
export const INVOICE_TYPE_FILTERS = [...INVOICE_DOC_TYPES, "all"] as const;
export type InvoiceTypeFilter = (typeof INVOICE_TYPE_FILTERS)[number];

/** `/invoices?type&status&partner&q&page` (18 §7). */
export const invoicesFilterSchema = z.object({
  type: lenient<InvoiceTypeFilter>(z.enum(INVOICE_TYPE_FILTERS), "all"),
  status: lenient<InvoiceStatusFilter>(z.enum(INVOICE_STATUS_FILTERS), "active"),
  partner: filterId,
  /** 番号 and 件名, partial match. */
  q: lenient<string | null>(z.string().trim().min(1).max(100), null),
  page: filterPage,
});
export type InvoicesFilter = z.output<typeof invoicesFilterSchema>;

// ---------------------------------------------------------------------------
// 定期請求・領収書 (18 §14, §15)
// ---------------------------------------------------------------------------

/** 月のキー `YYYY-MM` (18 §14.2). */
function monthKeyField(label: string) {
  return fromText(label, (text): Conversion<RecurringMonth> => {
    if (!isRecurringMonth(text)) return problem(`${label}は 2026-12 の形にしてください`);
    return ok(text);
  });
}

/** 対象月: −1 前月分 / 0 当月分 / 1 翌月分 (18 §14.1). */
const targetMonthOffsetField = fromText("対象月", (text): Conversion<-1 | 0 | 1> => {
  if (text === "-1" || text === "−1") return ok(-1);
  if (text === "0" || text === "") return ok(0);
  if (text === "1" || text === "+1") return ok(1);
  return problem("対象月は 前月分・当月分・翌月分 から選んでください");
});

/** A line of the template: the line of a document without its date (18 §14.1). */
export const recurringInvoiceLineSchema = invoiceLineSchema.omit({ date: true });
export type RecurringInvoiceLineFormInput = z.input<typeof recurringInvoiceLineSchema>;
export type ParsedRecurringInvoiceLine = z.output<typeof recurringInvoiceLineSchema>;

/**
 * 定期請求の追加・編集 (18 §14.1, §14.5): the template (the body of an invoice without the dates)
 * and the rule of the due dates. The edit form sends every field.
 */
export const recurringInvoiceSchema = z
  .object({
    paymentMethods: invoicePaymentMethodsSchema.optional(),
    automation: z.enum(["none", "draft", "issue", "send"]).default("none"),
    name: requiredText("名前", 60),
    partnerId: idField("取引先"),
    /** `{対象月}` is replaced when a draft is made. */
    title: optionalText("件名", INVOICE_TEXT_MAX.title),
    pricesIncludeTax: booleanField("単価の税"),
    note: optionalText("備考", INVOICE_TEXT_MAX.note),
    /** Empty → the default when a draft is made (the partner's revenue account, else 4040 or 4000). */
    revenueAccountId: optionalIdField("売上の科目"),
    /** Empty → the default when a draft is made (the account's, the partner's, 受託 or 共通). */
    segmentId: optionalIdField("セグメント"),
    lines: z
      .array(recurringInvoiceLineSchema, { error: "行の形式が正しくありません" })
      .min(1, { error: "行は 1 行以上にしてください" })
      .max(100, { error: "行は 100 行までにしてください" }),
    frequency: enumField("周期", RECURRING_INVOICE_FREQUENCIES),
    /** 31 = 末日. */
    issueDay: integerInRange("発行日", 1, 31),
    targetMonthOffset: targetMonthOffsetField,
    dueMonths: integerInRange("支払期限の月", 0, 3),
    /** 31 = 末日. */
    dueDay: integerInRange("支払期限の日", 1, 31),
    startDate: requiredDate("開始日"),
    endDate: optionalDate("終了日"),
  })
  .superRefine((value, ctx) => {
    if (value.endDate !== null && value.endDate < value.startDate) {
      ctx.addIssue({
        code: "custom",
        path: ["endDate"],
        message: "終了日は開始日以後にしてください",
      });
    }
    const dueProblem = recurringInvoiceDueRuleProblem(value.issueDay, value);
    if (dueProblem) ctx.addIssue({ code: "custom", path: ["dueDay"], message: dueProblem });
  });
export type RecurringInvoiceInput = z.input<typeof recurringInvoiceSchema>;
export type ParsedRecurringInvoice = z.output<typeof recurringInvoiceSchema>;

/** 下書きを作る (18 §14.3): the recurring invoice and the month of its due date. */
export const recurringInvoiceDraftSchema = z.object({
  recurringInvoiceId: idField("定期請求"),
  month: monthKeyField("月"),
});
export type RecurringInvoiceDraftInput = z.input<typeof recurringInvoiceDraftSchema>;

/** まとめて下書きを作る (18 §14.3). */
export const recurringInvoiceDraftsSchema = z.object({
  items: z
    .array(recurringInvoiceDraftSchema, { error: "下書きを作る定期請求を選んでください" })
    .min(1, { error: "下書きを作る定期請求を選んでください" })
    .max(500, { error: "一度に作れるのは 500 件までです" }),
});
export type RecurringInvoiceDraftsInput = z.input<typeof recurringInvoiceDraftsSchema>;

/** 領収書を発行 (18 §15.1, §15.4): empty 但し書き → 「<件名> の代金として」. */
export const receiptIssueSchema = z.object({
  issueDate: requiredDate("発行日"),
  proviso: optionalText("但し書き", RECEIPT_PROVISO_MAX),
  recipientName: optionalText("宛名", 160),
  note: optionalText("備考", INVOICE_TEXT_MAX.note).optional(),
  recipientContactName: recipientContactNameField,
});
export type ReceiptIssueInput = z.input<typeof receiptIssueSchema>;

/** The standalone form takes positive, tax-inclusive amounts and an optional bookkeeping instruction. */
export const standaloneReceiptSchema = receiptIssueSchema.extend({
  requestId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, "発行操作が正しくありません"),
  recipientPartnerId: optionalIdField("取引先"),
  recipientAddress: optionalText("住所", 300),
  recipientEmail: optionalText("メールアドレス", 254).refine(
    (value) => value === null || z.email().safeParse(value).success,
    "メールアドレスを確認してください",
  ),
  title: optionalText("件名", INVOICE_TEXT_MAX.title),
  transactionDate: requiredDate("取引日"),
  receivedOn: requiredDate("入金日"),
  amounts: z
    .array(
      z.object({
        amount: positiveYen("税込金額"),
        taxCategoryCode: salesTaxCategoryField,
      }),
    )
    .min(1)
    .max(20),
  recordSale: booleanField("売上を記録").default(false),
  walletId: optionalIdField("入金先"),
  accountId: optionalIdField("売上科目"),
  segmentId: optionalIdField("セグメント"),
});
export type StandaloneReceiptInput = z.input<typeof standaloneReceiptSchema>;

/** 領収書を無効にする (18 §15.4): the reason is required. */
export const receiptVoidSchema = z.object({ reason: requiredText("理由", 500) });
export type ReceiptVoidInput = z.input<typeof receiptVoidSchema>;
