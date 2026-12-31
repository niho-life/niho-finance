/**
 * Input schemas of the settings and setup repository (Zod). The repository parses every write with
 * them; Server Actions pass form values (strings) or typed values straight through, and turn a
 * `ZodError` into field errors. Messages are owner-facing Japanese.
 */
import {
  CSV_FORMAT_KEYS,
  directionMappingError,
  type GenericCsvConfig,
} from "@niho-finance/importers";
import {
  ACCOUNT_CODE_PATTERN,
  ACCOUNT_GROUPS,
  ACCOUNT_KINDS,
  ACCOUNTING_METHODS,
  AUDIT_ENTITIES,
  AUDIT_OPERATIONS,
  type AuditOperation,
  BANK_ACCOUNT_TYPES,
  CONSUMPTION_TAX_METHODS,
  corporateNumberProblem,
  DEFERRED_AMORTIZATION_MODES,
  ALL_DEPRECIATION_METHODS,
  defaultAccountingMethod,
  DOCUMENT_KINDS,
  DOCUMENT_GALLERY_STATUSES,
  DOCUMENT_LINK_KINDS,
  DOCUMENT_MAX_BYTES,
  DOCUMENT_SOURCES,
  DOCUMENT_TABS,
  FEE_WITHHOLDING_KINDS,
  getTaxCategory,
  INVOICE_DOC_TYPES,
  invoiceRegistrationNumberProblem,
  isAcceptedDocumentMime,
  isAccountGroupOf,
  isCalendarDate,
  isRecurringMonth,
  isSalesTaxCategoryCode,
  isTaxCategoryCode,
  isValidRuleRegex,
  normalizeCorporateNumber,
  normalizeInvoiceRegistrationNumber,
  parseQuantity,
  parseUnitPrice,
  INVOICE_ROUNDINGS,
  parseYenInput,
  PARTNER_KINDS,
  paymentTermsProblem,
  RECEIPT_PROVISO_MAX,
  RECIPIENT_CONTACT_NAME_MAX,
  RECURRING_INVOICE_FREQUENCIES,
  recurringInvoiceDueRuleProblem,
  RULE_MODES,
  RULE_REGEX_MAX_LENGTH,
  ACCRUAL_TYPES,
  SIDES,
  WALLET_KINDS,
  type BankAccountType,
  type CalendarDate,
  type DocumentMime,
  type EntryCounterpart,
  type Money,
  type PaymentTerms,
  type RecurringMonth,
  type RuleAction,
  type RuleMatch,
  type RuleSign,
  type SalesTaxCategoryCode,
} from "@niho-finance/ledger";
import {
  COMMUTE_METHODS,
  SHORT_TIME_CATEGORIES,
  DEPENDENT_CATEGORIES,
  DISABILITY_KINDS,
  isYearMonth,
  PREMIUM_TIMINGS,
  SELF_DISABILITY_KINDS,
  WIDOW_STATUSES,
  type YearMonth,
} from "@niho-finance/payroll";
import {
  CASHFLOW_CATEGORIES,
  SIMPLIFIED_TAX_CLASSES,
  STATEMENT_OTHER_NOTES_MAX,
  STATEMENT_TEXT_MAX_LENGTH,
  type SimplifiedTaxClass,
} from "@niho-finance/reports";
import { z } from "zod";
import { PLANNING_ROLE_LABELS } from "@niho-finance/reports";

import {
  requiredText,
  optionalText,
  requiredDate,
  optionalDate,
  positiveYen,
  optionalSignedYen,
  integerInRange,
  optionalIntegerInRange,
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
  convertInteger,
} from "./schema-fields";
export {
  requiredText,
  optionalText,
  requiredDate,
  optionalDate,
  positiveYen,
  optionalSignedYen,
  integerInRange,
  optionalIntegerInRange,
  idField,
  optionalIdField,
  booleanField,
  enumField,
} from "./schema-fields";

export function taxCategoryCodeField(label = "税区分") {
  return fromText(label, (text) => {
    if (text === "") return problem(`${label}を選んでください`);
    if (!isTaxCategoryCode(text)) return problem(`${label}が正しくありません`);
    return ok(text);
  });
}

/** Empty → `null`. */
export function optionalTaxCategoryCodeField(label = "税区分") {
  return orNull(
    fromText(label, (text): Conversion<string | null> => {
      if (text === "") return ok(null);
      if (!isTaxCategoryCode(text)) return problem(`${label}が正しくありません`);
      return ok(text);
    }),
  );
}

/** 法人番号: normalized (full-width digits, hyphens) and check-digit verified. Empty → `null`. */
export const optionalCorporateNumber = orNull(
  fromText("法人番号", (text): Conversion<string | null> => {
    const value = normalizeCorporateNumber(text);
    if (value === "") return ok(null);
    const reason = corporateNumberProblem(value);
    return reason ? problem(reason) : ok(value);
  }),
);

/** 登録番号: `T` + 13 digits with a valid check digit. Empty → `null`. */
export const optionalInvoiceRegistrationNumber = orNull(
  fromText("登録番号", (text): Conversion<string | null> => {
    const value = normalizeInvoiceRegistrationNumber(text);
    if (value === "") return ok(null);
    const reason = invoiceRegistrationNumberProblem(value);
    return reason ? problem(reason) : ok(value);
  }),
);

export const fiscalYearEndMonthField = integerInRange("決算月", 1, 12);

// ---------------------------------------------------------------------------
// Company (事業所)
// ---------------------------------------------------------------------------

const taxYen = (label: string) =>
  fromText(label, (text) => {
    const amount = parseYenInput(text);
    return amount === null || amount < 0n
      ? problem(`${label}は 0 円以上の整数で入力してください`)
      : ok(amount.toString());
  });

const localAuthority = z.object({
  name: z.string().trim().max(100),
  perCapitaAnnual: taxYen("均等割"),
  corporateTaxRateBp: z
    .number({ error: "法人税割は小数 1 位までの割合で入力してください" })
    .int()
    .min(0)
    .max(10000)
    .multipleOf(10),
});

export const localTaxSchema = z
  .object({
    prefecture: localAuthority,
    municipality: localAuthority,
  })
  .refine(({ prefecture, municipality }) => !!prefecture.name === !!municipality.name, {
    message: "都道府県と市区町村の名前を一緒に入力してください",
  });

const taxPeriod = z.object({
  startDate: requiredDate("開始日"),
  endDate: requiredDate("終了日"),
});

export const preBookTaxSchema = z.object({
  years: z
    .array(
      taxPeriod.extend({
        no: z.number().int().positive(),
        sales: taxYen("課税売上高"),
        specificSales: taxYen("最初の 6 か月の課税売上高"),
        payroll: taxYen("給与支払額")
          .nullish()
          .transform((value) => value ?? null),
      }),
    )
    .max(2),
  losses: z
    .array(
      taxPeriod.extend({
        amount: positiveYen("控除未済額").transform(String),
      }),
    )
    .max(10),
});
export type PreBookTax = z.output<typeof preBookTaxSchema>;

export const companyInputSchema = z
  .object({
    name: requiredText("商号", 200),
    nameKana: optionalText("カナ", 200),
    representative: optionalText("代表者", 200),
    address: optionalText("住所", 500),
    foundedOn: requiredDate("設立日"),
    fiscalYearEndMonth: fiscalYearEndMonthField,
    corporateNumber: optionalCorporateNumber,
    invoiceRegistrationNumber: optionalInvoiceRegistrationNumber,
    invoiceRegisteredOn: optionalDate("登録日"),
  })
  .superRefine((value, ctx) => {
    if (
      value.corporateNumber &&
      value.invoiceRegistrationNumber &&
      value.invoiceRegistrationNumber !== `T${value.corporateNumber}`
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["invoiceRegistrationNumber"],
        message: "登録番号は T と法人番号の 13 桁です。法人番号と合っているか確かめてください",
      });
    }
    if (value.invoiceRegisteredOn && !value.invoiceRegistrationNumber) {
      ctx.addIssue({
        code: "custom",
        path: ["invoiceRegisteredOn"],
        message: "登録日は登録番号と一緒に入力してください",
      });
    }
  });
export type CompanyInput = z.input<typeof companyInputSchema>;

// ---------------------------------------------------------------------------
// Fiscal years (会計期間)
// ---------------------------------------------------------------------------

/** Exempt years are tax-inclusive whatever was sent; taxable years default to tax-exclusive. */
function withAccountingMethod<
  T extends { consumptionTax: (typeof CONSUMPTION_TAX_METHODS)[number]; accountingMethod: unknown },
>(value: T) {
  const accountingMethod =
    value.consumptionTax === "exempt"
      ? ("tax_inclusive" as const)
      : ((value.accountingMethod as (typeof ACCOUNTING_METHODS)[number] | null) ??
        defaultAccountingMethod(value.consumptionTax));
  return { ...value, accountingMethod };
}

/** Ignored for exempt years; defaults to tax-exclusive for taxable years. */
const accountingMethodField = orNull(
  z.preprocess(
    (value) => (value === "" || value === undefined ? null : asText(value)),
    z.enum(ACCOUNTING_METHODS, { error: "経理方式を選んでください" }).nullable(),
  ),
);

const carryOverFields = {
  no: z.number().int().min(2).max(200),
  startDate: requiredDate("開始日"),
};

export const firstFiscalYearSchema = z
  .object({
    carryOver: z.object(carryOverFields).optional(),
    endDate: requiredDate("終了日"),
    consumptionTax: enumField("消費税の区分", CONSUMPTION_TAX_METHODS),
    accountingMethod: accountingMethodField,
  })
  .transform(withAccountingMethod);
export type FirstFiscalYearInput = z.input<typeof firstFiscalYearSchema>;

export const nextFiscalYearSchema = z
  .object({
    /** Defaults to 12 months after the previous year (`deriveNextFiscalYear`). */
    endDate: optionalDate("終了日"),
    consumptionTax: enumField("消費税の区分", CONSUMPTION_TAX_METHODS),
    accountingMethod: accountingMethodField,
  })
  .transform(withAccountingMethod);
export type NextFiscalYearInput = z.input<typeof nextFiscalYearSchema>;

export const fiscalYearUpdateSchema = z
  .object({
    id: idField("会計期間"),
    consumptionTax: enumField("消費税の区分", CONSUMPTION_TAX_METHODS),
    accountingMethod: accountingMethodField,
  })
  .transform(withAccountingMethod);
export type FiscalYearUpdateInput = z.input<typeof fiscalYearUpdateSchema>;

export const fiscalYearPeriodUpdateSchema = z.object({
  id: idField("会計期間"),
  no: carryOverFields.no.optional(),
  startDate: carryOverFields.startDate.optional(),
  /** 第 1 期 only: it starts on the founding date. Left out, the first day stays as it is. */
  foundedOn: requiredDate("設立日").optional(),
  endDate: requiredDate("終了日"),
});
export type FiscalYearPeriodUpdateInput = z.input<typeof fiscalYearPeriodUpdateSchema>;
export type FiscalYearPeriodUpdate = z.output<typeof fiscalYearPeriodUpdateSchema>;

// ---------------------------------------------------------------------------
// Accounts and sub-accounts (勘定科目・補助科目)
// ---------------------------------------------------------------------------

const accountCodeField = fromText("コード", (text) => {
  const code = toHalfWidthDigits(text);
  if (code === "") return problem("コードを入力してください");
  if (!ACCOUNT_CODE_PATTERN.test(code)) return problem("コードは 4 桁の数字です");
  return ok(code);
});

export const accountCreateSchema = z
  .object({
    code: accountCodeField,
    name: requiredText("名前", 100),
    kind: enumField("種類", ACCOUNT_KINDS),
    group: enumField("決算書の区分", ACCOUNT_GROUPS),
  })
  .superRefine((value, ctx) => {
    if (!isAccountGroupOf(value.kind, value.group)) {
      ctx.addIssue({
        code: "custom",
        path: ["group"],
        message: "決算書の区分が種類に合いません。種類に合う区分を選んでください",
      });
    }
  });
export type AccountCreateInput = z.input<typeof accountCreateSchema>;

/** The columns edited in the list (10 §4.3). Omitted keys are left as they are. */
export const accountUpdateSchema = z.object({
  id: idField("勘定科目"),
  name: requiredText("名前", 100).optional(),
  group: enumField("決算書の区分", ACCOUNT_GROUPS).optional(),
  defaultTaxCategoryCode: optionalTaxCategoryCodeField("既定の税区分").optional(),
  isCashLike: booleanField("現預金").optional(),
  cashflowCategory: z
    .union([enumField("資金繰りの区分", CASHFLOW_CATEGORIES), z.literal(""), z.null()])
    .optional(),
  planningRole: z
    .preprocess(
      (value) => (value === "" ? null : value),
      z.enum(Object.keys(PLANNING_ROLE_LABELS) as (keyof typeof PLANNING_ROLE_LABELS)[]).nullable(),
    )
    .optional(),
  /** 勘定科目コードの上書き (17-financial-statements §6.4). Empty = back to the standard code. */
  eTaxCode: optionalText("勘定科目コード", 30).optional(),
});
export type AccountUpdateInput = z.input<typeof accountUpdateSchema>;

export const subAccountCreateSchema = z.object({
  accountId: idField("勘定科目"),
  name: requiredText("名前", 100),
});
export type SubAccountCreateInput = z.input<typeof subAccountCreateSchema>;

export const subAccountUpdateSchema = z.object({
  id: idField("補助科目"),
  name: requiredText("名前", 100),
});
export type SubAccountUpdateInput = z.input<typeof subAccountUpdateSchema>;

/** 無効にする / 有効にする. */
export const activeToggleSchema = z.object({
  id: idField("対象"),
  isActive: booleanField("状態"),
});
export type ActiveToggleInput = z.input<typeof activeToggleSchema>;

// ---------------------------------------------------------------------------
// Tax rate rules (税率規則)
// ---------------------------------------------------------------------------

export const taxRateRuleCreateSchema = z
  .object({
    taxCategoryCode: taxCategoryCodeField(),
    effectiveFrom: requiredDate("適用の開始日"),
    effectiveTo: optionalDate("適用の終了日"),
    ratePercent: integerInRange("税率", 0, 100),
    deductiblePercent: optionalIntegerInRange("控除割合", 0, 100),
    note: optionalText("メモ", 200),
  })
  .superRefine((value, ctx) => {
    if (value.effectiveTo !== null && value.effectiveTo < value.effectiveFrom) {
      ctx.addIssue({
        code: "custom",
        path: ["effectiveTo"],
        message: "適用の終了日は開始日より後にしてください",
      });
    }
  });
export type TaxRateRuleCreateInput = z.input<typeof taxRateRuleCreateSchema>;

export const taxRateRuleToggleSchema = z.object({
  id: idField("税率規則"),
  enabled: booleanField("有効"),
});
export type TaxRateRuleToggleInput = z.input<typeof taxRateRuleToggleSchema>;

// ---------------------------------------------------------------------------
// Wallets (口座)
// ---------------------------------------------------------------------------

const walletFields = {
  name: requiredText("名前", 100),
  kind: enumField("種類", WALLET_KINDS),
  /** Defaults to the account of the kind (bank → 1100, …). */
  accountId: optionalIdField("紐づく科目"),
  defaultSegmentId: optionalIdField("既定セグメント"),
  /** Statement balance on `openingBalanceDate` for reconciling imports (S4); not posted. */
  openingBalanceDate: optionalDate("明細の残高の日付"),
  openingBalance: optionalSignedYen("明細の残高"),
  note: optionalText("メモ", 500),
};

export const walletCreateSchema = z.object(walletFields);
export type WalletCreateInput = z.input<typeof walletCreateSchema>;

export const walletUpdateSchema = z.object({
  id: idField("口座"),
  name: walletFields.name.optional(),
  kind: walletFields.kind.optional(),
  accountId: walletFields.accountId.optional(),
  defaultSegmentId: walletFields.defaultSegmentId.optional(),
  openingBalanceDate: walletFields.openingBalanceDate.optional(),
  openingBalance: walletFields.openingBalance.optional(),
  note: walletFields.note.optional(),
});
export type WalletUpdateInput = z.input<typeof walletUpdateSchema>;

// ---------------------------------------------------------------------------
// Partners (取引先)
// ---------------------------------------------------------------------------

export const partnerCreateSchema = z.object({
  name: requiredText("名前", 200),
  nameKana: optionalText("カナ", 200),
  kind: enumField("区分", PARTNER_KINDS),
  invoiceRegistrationNumber: optionalInvoiceRegistrationNumber,
  defaultAccountId: optionalIdField("既定の科目"),
  defaultSegmentId: optionalIdField("既定のセグメント"),
  defaultTaxCategoryCode: optionalTaxCategoryCodeField("既定の税区分"),
});
export type PartnerCreateInput = z.input<typeof partnerCreateSchema>;

export const partnerUpdateSchema = z.object({
  id: idField("取引先"),
  name: requiredText("名前", 200).optional(),
  nameKana: optionalText("カナ", 200).optional(),
  kind: enumField("区分", PARTNER_KINDS).optional(),
  invoiceRegistrationNumber: optionalInvoiceRegistrationNumber.optional(),
  defaultAccountId: optionalIdField("既定の科目").optional(),
  defaultSegmentId: optionalIdField("既定のセグメント").optional(),
  defaultTaxCategoryCode: optionalTaxCategoryCodeField("既定の税区分").optional(),
});
export type PartnerUpdateInput = z.input<typeof partnerUpdateSchema>;

// ---------------------------------------------------------------------------
// Segments and memo tags (セグメント・タグ)
// ---------------------------------------------------------------------------

const segmentCodeField = fromText("コード", (text) => {
  if (text === "") return problem("コードを入力してください");
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(text)) {
    return problem("コードは半角の英小文字・数字・_ ・- で 32 文字以内にしてください");
  }
  return ok(text);
});

export const segmentCreateSchema = z.object({
  code: segmentCodeField,
  name: requiredText("名前", 100),
});
export type SegmentCreateInput = z.input<typeof segmentCreateSchema>;

export const segmentUpdateSchema = z.object({
  id: idField("セグメント"),
  code: segmentCodeField.optional(),
  name: requiredText("名前", 100).optional(),
});
export type SegmentUpdateInput = z.input<typeof segmentUpdateSchema>;

export const memoTagCreateSchema = z.object({ name: requiredText("名前", 50) });
export type MemoTagCreateInput = z.input<typeof memoTagCreateSchema>;

export const memoTagUpdateSchema = z.object({
  id: idField("タグ"),
  name: requiredText("名前", 50),
});
export type MemoTagUpdateInput = z.input<typeof memoTagUpdateSchema>;

// ---------------------------------------------------------------------------
// Opening entries (開始仕訳, 10 §3 Step 5)
// ---------------------------------------------------------------------------

export const openingCostLineSchema = z.object({
  /** 名目, e.g. 登録免許税 */
  description: requiredText("名目", 100),
  amount: positiveYen("金額"),
  date: requiredDate("日付"),
  /** A wallet (役員立替 or a bank); empty → 役員借入金 without a wallet. */
  paidFromWalletId: optionalIdField("支払元"),
  taxCategoryCode: taxCategoryCodeField(),
});
export type OpeningCostLineInput = z.input<typeof openingCostLineSchema>;

export const openingInputSchema = z.object({
  capital: z.object({
    date: requiredDate("払込の日付"),
    amount: positiveYen("資本金"),
    walletId: idField("入金先の口座"),
  }),
  /** 創立費: costs of the incorporation itself. */
  formationCosts: z.array(openingCostLineSchema).max(50, { error: "創立費は 50 行までです" }),
  /** 開業費: costs between the incorporation and the opening. */
  startupCosts: z.array(openingCostLineSchema).max(50, { error: "開業費は 50 行までです" }),
});
export type OpeningInput = z.input<typeof openingInputSchema>;
export type ParsedOpeningInput = z.output<typeof openingInputSchema>;

// ---------------------------------------------------------------------------
// Journal entries (取引, 11-transactions §4–§6)
// ---------------------------------------------------------------------------

/** Whole yen, 1 or more; empty or 0 → `null` (an optional amount such as a transfer fee). */
export function optionalPositiveYen(label: string) {
  return orNull(
    fromText(label, (text): Conversion<Money | null> => {
      if (text === "") return ok(null);
      const amount = parseYenInput(text);
      if (amount === null) return problem(`${label}は円の整数で入力してください`);
      return ok(amount === 0n ? null : amount);
    }),
  );
}

/** 入金先 / 支払元: `wallet:<id>` or `account:<id>` (one select with two optgroups, 11 §4.1). */
function parseCounterpart(text: string, label: string): Conversion<EntryCounterpart> {
  const match = /^(wallet|account):(\S{1,64})$/.exec(text);
  const id = match?.[2];
  if (!match || !id) return problem(`${label}が正しくありません`);
  return ok(
    match[1] === "wallet" ? { kind: "wallet", walletId: id } : { kind: "account", accountId: id },
  );
}

function counterpartField(label: string) {
  return fromText(label, (text) =>
    text === "" ? problem(`${label}を選んでください`) : parseCounterpart(text, label),
  );
}

/** Tag ids (a row of checkboxes): an array, one id or nothing. Duplicates are dropped. */
const memoTagIdsField = z
  .preprocess(
    (value): unknown[] => {
      if (value === undefined || value === null || value === "") return [];
      if (!Array.isArray(value)) return [value];
      const list: unknown[] = value;
      return list;
    },
    z
      .array(z.string({ error: "タグが正しくありません" }).min(1).max(64), {
        error: "タグが正しくありません",
      })
      .max(30, { error: "タグは 30 個までにしてください" }),
  )
  .optional()
  .transform((ids) => [...new Set(ids ?? [])]);

const entryDateField = requiredDate("日付");
const entryDescriptionField = requiredText("摘要", 200);
export const expenseScheduleSchema = z.object({
  startMonth: z.string().refine(isRecurringMonth, "開始月を確認してください"),
  months: z.number().int().min(2).max(120),
  taxTiming: z.enum(["monthly", "at_payment"]).default("monthly"),
});
export type { ExpenseScheduleInput } from "@niho-finance/ledger";
const simpleEntryDetailSchema = z.object({
  schedule: expenseScheduleSchema.optional(),
  accountId: idField("科目"),
  amount: signedYen("金額"),
  taxCategoryCode: taxCategoryCodeField(),
  segmentId: optionalIdField("セグメント"),
  memoTagIds: memoTagIdsField,
});

function checkSimpleEntryTiming(
  input: {
    timing: "settled" | "later";
    dueDate: CalendarDate | null;
    entryDate: CalendarDate;
    partnerId: string | null;
    counterpart: EntryCounterpart | null;
  },
  ctx: z.RefinementCtx,
  label: string,
): void {
  if (input.timing === "settled") {
    if (!input.counterpart)
      ctx.addIssue({
        code: "custom",
        path: ["counterpart"],
        message: `${label}を選んでください`,
      });
    return;
  }
  if (!input.partnerId)
    ctx.addIssue({ code: "custom", path: ["partnerId"], message: "取引先を選んでください" });
  if (!input.dueDate || input.dueDate < input.entryDate) {
    ctx.addIssue({
      code: "custom",
      path: ["dueDate"],
      message: input.dueDate ? "期日は発生日以後にしてください" : "期日を入力してください",
    });
  }
}

/** 収入 (11 §4.1). The amount is tax-inclusive. */
const incomeEntryFields = z.object({
  schedule: expenseScheduleSchema.optional(),
  externalNumber: optionalText("先方番号", 100).optional(),
  externalIssuer: optionalText("採番者", 200).optional(),
  duplicateReason: optionalText("別取引として記録する理由", 300).optional(),
  type: z.literal("income"),
  entryDate: entryDateField,
  description: entryDescriptionField,
  timing: z.enum(["settled", "later"]).default("settled"),
  dueDate: optionalDate("期日"),
  documentId: optionalIdField("証憑"),
  detailLines: z
    .array(simpleEntryDetailSchema)
    .max(40, { error: "内訳は 40 行まで追加できます" })
    .default([]),
  accountId: idField("科目"),
  amount: positiveYen("金額"),
  taxCategoryCode: taxCategoryCodeField(),
  segmentId: optionalIdField("セグメント"),
  partnerId: optionalIdField("取引先"),
  memoTagIds: memoTagIdsField,
});

/** The settled counterpart is required only when the transaction has already settled. */
function flowEntrySchema<T extends "income" | "expense">(type: T, label: string) {
  const counterpart = orNull(
    fromText(label, (text): Conversion<EntryCounterpart | null> =>
      text === "" ? ok(null) : parseCounterpart(text, label),
    ),
  );
  return incomeEntryFields
    .extend({ type: z.literal(type), counterpart })
    .superRefine((input, ctx) => checkSimpleEntryTiming(input, ctx, label))
    .transform((input) => ({
      ...input,
      counterpart: input.timing === "later" ? null : input.counterpart,
    }));
}

export const incomeEntrySchema = flowEntrySchema("income", "入金先");
export const expenseEntrySchema = flowEntrySchema("expense", "支払元");

/** 振替 (11 §4.3): between two wallets, with an optional fee. */
export const transferEntrySchema = z.object({
  type: z.literal("transfer"),
  entryDate: entryDateField,
  description: entryDescriptionField,
  fromWalletId: idField("出金元の口座"),
  toWalletId: idField("入金先の口座"),
  amount: positiveYen("金額"),
  fee: optionalPositiveYen("手数料"),
  memoTagIds: memoTagIdsField,
});

/** 収入 / 支出 / 振替, told apart by `type`. */
export const simpleEntrySchema = z.discriminatedUnion(
  "type",
  [incomeEntrySchema, expenseEntrySchema, transferEntrySchema],
  { error: "取引の種類が正しくありません。画面を読み込み直してください" },
);
export type SimpleEntryFormInput = z.input<typeof simpleEntrySchema>;
export type ParsedSimpleEntry = z.output<typeof simpleEntrySchema>;

/** The kinds a new 伝票 can have (11 §4.4). */
export const VOUCHER_KINDS = ["normal", "adjusting"] as const;
/** A correction keeps the original's kind (振替・開始) or becomes 通常 / 決算整理 (11 §1). */
export const CORRECTION_KINDS = ["normal", "adjusting", "transfer", "opening"] as const;

export const voucherLineSchema = z.object({
  side: enumField("貸借", SIDES),
  accountId: idField("科目"),
  subAccountId: optionalIdField("補助科目"),
  amount: positiveYen("金額"),
  taxCategoryCode: taxCategoryCodeField(),
  segmentId: optionalIdField("セグメント"),
  partnerId: optionalIdField("取引先"),
  description: optionalText("摘要", 200),
  memoTagIds: memoTagIdsField,
});
export type VoucherLineFormInput = z.input<typeof voucherLineSchema>;

function voucherSchema<const K extends readonly [string, ...string[]]>(kinds: K) {
  return z.object({
    kind: enumField("種類", kinds),
    entryDate: entryDateField,
    description: entryDescriptionField,
    /** The partner of the rows left blank. */
    partnerId: optionalIdField("取引先"),
    memoTagIds: memoTagIdsField,
    lines: z
      .array(voucherLineSchema, { error: "行の形式が正しくありません" })
      .min(2, { error: "行は 2 行以上にしてください" })
      .max(100, { error: "行は 100 行までにしてください" }),
  });
}

/** 伝票 (11 §4.4). */
export const voucherEntrySchema = voucherSchema(VOUCHER_KINDS);
export type VoucherEntryFormInput = z.input<typeof voucherEntrySchema>;
export type ParsedVoucherEntry = z.output<typeof voucherEntrySchema>;
export const copiedVoucherSchema = voucherSchema(["normal", "adjusting", "transfer"]);

/** 取消 (11 §1, §5): the reason is stored on the entry and in the audit log. */
export const voidEntrySchema = z.object({ reason: requiredText("理由", 500) });
export type VoidEntryInput = z.input<typeof voidEntrySchema>;

/** 訂正 (11 §1, §6): 取消 with the reason, then the replacement written as a 伝票. */
export const correctEntrySchema = z.object({
  reason: requiredText("理由", 500),
  replacement: voucherSchema(CORRECTION_KINDS),
});
export type CorrectEntryInput = z.input<typeof correctEntrySchema>;

// ---------------------------------------------------------------------------
// 締め (11 §7)
// ---------------------------------------------------------------------------

/** Empty → 締めない. The reason is required when the close moves back (checked by `closeFiscalYearThrough`). */
export const closeFiscalYearSchema = z.object({
  lockedThrough: optionalDate("締め日"),
  reason: optionalText("理由", 500),
});
export type CloseFiscalYearInput = z.input<typeof closeFiscalYearSchema>;

// ---------------------------------------------------------------------------
// Filters of the lists (URL search parameters, 11 §3, §8)
// ---------------------------------------------------------------------------

/** A search parameter may repeat; the first value counts. */
function firstValue(value: unknown): unknown {
  return Array.isArray(value) ? (value as unknown[])[0] : value;
}

/** URL parameters are typed by hand: anything unexpected falls back to the default, never an error. */
function lenient<T>(schema: z.ZodType<T>, fallback: T) {
  return z.preprocess(firstValue, schema).catch(fallback);
}

const filterDate = lenient<CalendarDate | null>(z.string().refine(isCalendarDate), null);
const filterId = lenient<string | null>(z.string().trim().min(1).max(64), null);
const filterPage = lenient(z.coerce.number().int().min(1).max(100_000), 1);

/**
 * 状態 of the journal list: 登録済み (default: the entries in force, reversals left out) /
 * 取消済み (the voided entries and their reversals) / すべて.
 */
export const ENTRY_STATUS_FILTERS = ["posted", "voided", "all"] as const;
export type EntryStatusFilter = (typeof ENTRY_STATUS_FILTERS)[number];

/** `/entries?from&to&account&partner&segment&tag&status&q&page` (11 §3). */
export const entriesFilterSchema = z.object({
  from: filterDate,
  to: filterDate,
  account: filterId,
  partner: filterId,
  segment: filterId,
  tag: filterId,
  status: lenient<EntryStatusFilter>(z.enum(ENTRY_STATUS_FILTERS), "posted"),
  /** 摘要 and the lines' 摘要, partial match. */
  q: lenient<string | null>(z.string().trim().min(1).max(100), null),
  page: filterPage,
});
export type EntriesFilter = z.output<typeof entriesFilterSchema>;

/** `/settings/audit-log?entity&from&to&page` (11 §8). */
export const auditLogFilterSchema = z.object({
  entity: lenient<(typeof AUDIT_ENTITIES)[number] | null>(z.enum(AUDIT_ENTITIES), null),
  actor: lenient<string | null>(z.string().trim().min(1).max(200), null),
  operation: lenient<AuditOperation | null>(z.enum(AUDIT_OPERATIONS), null),
  q: lenient<string | null>(z.string().trim().min(1).max(100), null),
  from: filterDate,
  to: filterDate,
  page: filterPage,
});
export type AuditLogFilter = z.output<typeof auditLogFilterSchema>;

// ---------------------------------------------------------------------------
// 請求 (18-invoicing §3, §8–§10, §12)
// ---------------------------------------------------------------------------

/** Whole yen, negative allowed (a discount), 0 allowed; required. */
function signedYen(label: string) {
  return fromText(label, (text): Conversion<Money> => {
    if (text === "") return problem(`${label}を入力してください`);
    const amount = parseYenInput(text, { allowNegative: true });
    if (amount === null) return problem(`${label}は円の整数で入力してください`);
    return ok(amount);
  });
}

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
export type InvoiceLineFormInput = z.input<typeof invoiceLineSchema>;
export type ParsedInvoiceLine = z.output<typeof invoiceLineSchema>;

const invoiceTextLineSchema = z.object({
  kind: z.literal("text"),
  date: optionalDate("日付"),
  name: requiredText("品名", INVOICE_TEXT_MAX.lineName),
});

/** A document line, including print-only text. Existing callers without `kind` remain amount rows. */
export type InvoiceDocumentLineFormInput =
  (InvoiceLineFormInput & { kind?: "amount" }) | z.input<typeof invoiceTextLineSchema>;
export type ParsedInvoiceDocumentLine =
  (ParsedInvoiceLine & { kind: "amount" }) | z.output<typeof invoiceTextLineSchema>;
export const invoiceDocumentLineSchema: z.ZodType<
  ParsedInvoiceDocumentLine,
  InvoiceDocumentLineFormInput
> = z.preprocess(
  (value) =>
    value && typeof value === "object" && !Array.isArray(value) && !("kind" in value)
      ? { ...value, kind: "amount" }
      : value,
  z.discriminatedUnion("kind", [
    invoiceLineSchema.extend({ kind: z.literal("amount") }),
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

/** The body of a draft, shared by the new and the edit forms (18 §8). */
const invoiceDraftFields = {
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

/** A mail address as the mail form takes it (no display names, no lists inside). */
const MAIL_ADDRESS_PATTERN = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

/** 宛先 of a mail: addresses separated by commas or spaces, 1 to 5, duplicates dropped. */
const mailRecipientsField = fromText("宛先", (text): Conversion<string[]> => {
  const list = [...new Set(text.split(/[\s,、;]+/).filter((item) => item !== ""))];
  if (list.length === 0) return problem("宛先のメールアドレスを入れてください");
  if (list.length > 5) return problem("宛先は 5 件までにしてください");
  const bad = list.find((item) => item.length > 254 || !MAIL_ADDRESS_PATTERN.test(item));
  if (bad) return problem(`「${bad}」はメールアドレスの形ではありません。確かめてください`);
  return ok(list);
});

export const mailCcField = fromText("CC", (text): Conversion<string[]> =>
  text === ""
    ? ok([])
    : (() => {
        const result = mailRecipientsField.safeParse(text);
        return result.success
          ? ok(result.data)
          : problem("CC のメールアドレスを 5 件以内で入力してください");
      })(),
).optional();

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

export const invoiceBuildingNameSchema = z.object({
  buildingName: optionalText("建物名・部署名", 100).refine(
    (value) => value === null || !/[\r\n\u2028\u2029]/.test(value),
    "建物名・部署名は1行で入力してください",
  ),
});

/** 種別 of the list: すべて (default) / 請求書 / 見積書 / 納品書. */
export const INVOICE_TYPE_FILTERS = [...INVOICE_DOC_TYPES, "all"] as const;
export type InvoiceTypeFilter = (typeof INVOICE_TYPE_FILTERS)[number];

/**
 * The visible default excludes void documents. The older open and issued filters retain their
 * meaning for existing links and callers.
 */
export const INVOICE_STATUS_FILTERS = [
  "active",
  "open",
  "draft",
  "issued",
  "unsent",
  "sent",
  "paid",
  "void",
  "all",
] as const;
export type InvoiceStatusFilter = (typeof INVOICE_STATUS_FILTERS)[number];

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

// Imports (取込, 12-imports)
// ---------------------------------------------------------------------------

/** Largest CSV file accepted (12-imports §1.2). The Server Actions' body limit matches it. */
export const MAX_CSV_FILE_BYTES = 10 * 1024 * 1024;

/** Highest 0-based column a mapping may name (statement CSVs have a handful of columns). */
const MAX_CSV_COLUMN = 199;

const CSV_ORDERS = ["asc", "desc", "auto"] as const;

const OPTIONAL_CSV_COLUMNS = [
  "month",
  "day",
  "direction",
  "amount",
  "deposit",
  "withdrawal",
  "balance",
  "counterparty",
] as const;

/** A 0-based column chosen in a select: a number, or its text (form values). */
function csvColumnField(label: string) {
  return fromText(label, (text) => {
    if (text === "") return problem(`${label}を選んでください`);
    return convertInteger(label, text, 0, MAX_CSV_COLUMN);
  });
}

/** Empty (「なし」) or `null` → `null`: the column is not mapped. */
function optionalCsvColumnField(label: string) {
  return orNull(
    fromText(label, (text): Conversion<number | null> =>
      text === "" ? ok(null) : convertInteger(label, text, 0, MAX_CSV_COLUMN),
    ),
  );
}

/** A CSV format key from a select; empty or `null` → `null` (自動判別). */
function optionalCsvFormatField(label: string) {
  return orNull(
    z.preprocess(
      (value) => (value === "" || value === null || value === undefined ? null : asText(value)),
      z.enum(CSV_FORMAT_KEYS, { error: `${label}を選んでください` }).nullable(),
    ),
  );
}

/**
 * Column mapping of the generic format (`GenericCsvConfig`, 12-imports §1.2): the date and the
 * description, and either the signed amount or the withdrawal / deposit columns. The output is a
 * `GenericCsvConfig` without the columns that are not mapped, so it can be saved on the wallet.
 */
export const genericCsvConfigSchema = z
  .object(
    {
      headerRows: fromText("ヘッダ行の数", (text) =>
        text === "" ? ok(1) : convertInteger("ヘッダ行の数", text, 0, 50),
      ).default(1),
      columns: z.object(
        {
          date: csvColumnField("日付の列"),
          month: optionalCsvColumnField("月の列"),
          day: optionalCsvColumnField("日の列"),
          direction: optionalCsvColumnField("入出金の区分の列"),
          description: csvColumnField("摘要の列"),
          amount: optionalCsvColumnField("金額（符号付き）の列"),
          deposit: optionalCsvColumnField("入金の列"),
          withdrawal: optionalCsvColumnField("出金の列"),
          balance: optionalCsvColumnField("残高の列"),
          counterparty: optionalCsvColumnField("相手の列"),
        },
        { error: "列の対応を指定してください" },
      ),
      ignoredDirectionColumns: z.array(csvColumnField("使わない区分の列")).optional(),
      directionValues: z
        .object({
          deposit: z.array(z.string()),
          withdrawal: z.array(z.string()),
          ignore: z.array(z.string()),
        })
        .optional(),
      invertSign: booleanField("金額の正を出金として扱う").default(false),
      order: z
        .preprocess(
          (value) => (value === "" || value === null ? "auto" : asText(value)),
          z.enum(CSV_ORDERS, { error: "並びは 自動・古い順・新しい順 のどれかを選んでください" }),
        )
        .default("auto"),
    },
    { error: "列の対応を指定してください" },
  )
  .superRefine((value, ctx) => {
    const { amount, deposit, withdrawal, month, day, direction } = value.columns;
    if ((month === null) !== (day === null)) {
      ctx.addIssue({
        code: "custom",
        path: ["columns", month === null ? "month" : "day"],
        message: "月と日の列を両方選んでください",
      });
    }
    if (direction !== null && (amount === null || value.invertSign)) {
      ctx.addIssue({
        code: "custom",
        path: ["columns", "direction"],
        message: "入出金の区分は金額の列と組み合わせてください",
      });
    }
    if (value.directionValues) {
      const error = directionMappingError(value.directionValues);
      if (error) ctx.addIssue({ code: "custom", path: ["directionValues"], message: error });
    }
    const split = deposit !== null || withdrawal !== null;
    if (amount !== null && split) {
      ctx.addIssue({
        code: "custom",
        path: ["columns", "amount"],
        message: "金額（符号付き）と出金・入金は、どちらか一方だけを選んでください",
      });
    } else if (amount === null && !split) {
      ctx.addIssue({
        code: "custom",
        path: ["columns", "amount"],
        message: "金額（符号付き）か、出金・入金の列を選んでください",
      });
    }
    const seen = new Set<number>();
    for (const [key, column] of Object.entries(value.columns)) {
      if (column === null) continue;
      if (seen.has(column)) {
        ctx.addIssue({
          code: "custom",
          path: ["columns", key],
          message: "同じ列を 2 つの項目に選んでいます。列の対応を確かめてください",
        });
      }
      seen.add(column);
    }
  })
  .transform((value): GenericCsvConfig => {
    const columns: GenericCsvConfig["columns"] = {
      date: value.columns.date,
      description: value.columns.description,
    };
    for (const key of OPTIONAL_CSV_COLUMNS) {
      const column = value.columns[key];
      if (column !== null) columns[key] = column;
    }
    return {
      ...(value.directionValues ? { directionValues: value.directionValues } : {}),
      ...(value.ignoredDirectionColumns?.length
        ? { ignoredDirectionColumns: value.ignoredDirectionColumns }
        : {}),
      headerRows: value.headerRows,
      columns,
      invertSign: value.invertSign,
      order: value.order,
    };
  });
export type GenericCsvConfigInput = z.input<typeof genericCsvConfigSchema>;

/** 取込の設定 of a bank / card / other wallet: the format (`null` = 自動判別) and, for 汎用, the mapping. */
export const walletImporterInputSchema = z.object({
  walletId: idField("口座"),
  importer: optionalCsvFormatField("取込形式"),
  importerConfig: orNull(genericCsvConfigSchema.nullable()),
});
export type WalletImporterInput = z.input<typeof walletImporterInputSchema>;
export type ParsedWalletImporterInput = z.output<typeof walletImporterInputSchema>;

const statementUrlMessage = "https で始まる URL を入力してください";
export const statementSourceInputSchema = z.object({
  walletId: idField("口座"),
  statementUrl: fromText("明細のページ", (text): Conversion<string | null> => {
    if (text === "") return ok(null);
    if (text.length > 500 || !/^https:\/\/[^/\\\s]+/iu.test(text) || /[\s\\]/u.test(text)) {
      return problem(statementUrlMessage);
    }
    const url = URL.parse(text);
    if (!url || url.protocol !== "https:" || url.username || url.password) {
      return problem(statementUrlMessage);
    }
    return ok(text);
  }),
  statementReminder: z.boolean(),
});

const STRIPE_ACCOUNT_ID_PATTERN = /^acct_[A-Za-z0-9]{8,64}$/;
/**
 * The environment variables a Stripe key may be read from (12-imports §4.1): only names under
 * `NIHO_FINANCE_STRIPE_`, so a connection can never send another secret (`DATABASE_URL`, …) to
 * Stripe as its API key.
 */
export const STRIPE_KEY_NAME_PATTERN = /^NIHO_FINANCE_STRIPE_[A-Z0-9_]{1,44}$/;
const STRIPE_KEY_PATTERN = /^(?:rk|sk)_/i;

/** Stripe の接続: the account ID and the name of the environment variable holding its key (§4.1). */
export const stripeAccountLinkInputSchema = z.object({
  walletId: idField("口座"),
  stripeAccountId: fromText("アカウント ID", (text) => {
    if (text === "") return problem("アカウント ID を入力してください");
    if (!STRIPE_ACCOUNT_ID_PATTERN.test(text)) {
      return problem("アカウント ID は acct_ で始まる Stripe のアカウント ID です");
    }
    return ok(text);
  }),
  secretName: fromText("鍵の名前", (text) => {
    if (text === "") return problem("鍵の名前を入力してください");
    if (STRIPE_KEY_PATTERN.test(text)) {
      return problem("鍵そのものは入力しません。鍵を置いた環境変数の名前を入力してください");
    }
    if (!STRIPE_KEY_NAME_PATTERN.test(text)) {
      return problem(
        "鍵の名前は NIHO_FINANCE_STRIPE_ で始まる環境変数の名前にします（大文字の英数字と _。例 NIHO_FINANCE_STRIPE_KEY_PLATFORM）",
      );
    }
    return ok(text);
  }),
});
export type StripeAccountLinkInput = z.input<typeof stripeAccountLinkInputSchema>;

/**
 * A CSV file to preview or import (12-imports §1.2). `format` and `config` override what the wallet
 * has saved; `rememberFormat` (「この形式と列対応を口座に保存し、次回から使う」) only matters to the import.
 */
export const csvImportInputSchema = z.object({
  section: z.number().int().nonnegative().default(0),
  walletId: idField("口座"),
  fileName: requiredText("ファイル名", 255),
  /** Any `Uint8Array` (a Node `Buffer` too), whatever buffer backs it. */
  bytes: z
    .custom<Uint8Array>((value) => value instanceof Uint8Array, {
      error: "ファイルを選んでください",
    })
    .refine((bytes) => bytes.byteLength > 0, { error: "ファイルが空です" })
    .refine((bytes) => bytes.byteLength <= MAX_CSV_FILE_BYTES, {
      error: "ファイルが大きすぎます（10 MB まで）",
    }),
  format: optionalCsvFormatField("取込形式"),
  config: orNull(genericCsvConfigSchema.nullable()),
  rememberFormat: booleanField("取込形式の保存").default(true),
});
export type CsvImportInput = z.input<typeof csvImportInputSchema>;
export type ParsedCsvImportInput = z.output<typeof csvImportInputSchema>;

// ---------------------------------------------------------------------------
// 明細 (15-statements)
// ---------------------------------------------------------------------------

/** 状態 of the statement list (15 §3): 未処理 (default) / 登録済み / 振替 / 無視. */
export const STATEMENT_STATUS_FILTERS = ["pending", "registered", "transfer", "ignored"] as const;
export type StatementStatusFilter = (typeof STATEMENT_STATUS_FILTERS)[number];

/** `/statements?from&to&batch&wallet&status&q&by&page` (15 §3). */
export const statementsFilterSchema = z.object({
  from: filterDate,
  to: filterDate,
  batch: filterId,
  wallet: filterId,
  item: filterId,
  status: lenient<StatementStatusFilter>(z.enum(STATEMENT_STATUS_FILTERS), "pending"),
  /** 摘要・振込人, partial match; digits and separators only → the amount (|金額|). */
  q: lenient<string | null>(z.string().trim().min(1).max(100), null),
  /** `rule`: settled by a rule without the owner (the settled tabs only). */
  by: lenient<"rule" | null>(z.literal("rule"), null),
  page: filterPage,
});
export type StatementsFilter = z.output<typeof statementsFilterSchema>;

/** A line of 登録 (one, or several for 分割, 15 §9). The amount is tax-inclusive. */
export const statementLineSchema = z.object({
  schedule: expenseScheduleSchema.optional(),
  side: z.enum(["debit", "credit"]).optional(),
  subAccountId: optionalIdField("補助科目"),
  accountId: idField("科目"),
  /** Empty → the whole amount of the statement line (only with one line). */
  amount: optionalPositiveYen("金額"),
  taxCategoryCode: taxCategoryCodeField(),
  segmentId: optionalIdField("セグメント"),
  /** Empty → the entry's partner. */
  partnerId: optionalIdField("取引先"),
  description: optionalText("摘要", 200),
});
export type StatementLineFormInput = z.input<typeof statementLineSchema>;

/** 登録 of a statement line (15 §1, §5, §9). */
export const registerStatementSchema = z.object({
  /** Empty → the line's own description (cut to 200 characters). */
  description: optionalText("摘要", 200),
  partnerId: optionalIdField("取引先"),
  /** The rule whose suggestion is being registered (its hit count goes up). */
  ruleId: optionalIdField("ルール"),
  lines: z
    .array(statementLineSchema, { error: "行の形式が正しくありません" })
    .min(1, { error: "行を 1 行以上入れてください" })
    .max(30, { error: "行は 30 行までにしてください" }),
});
export type RegisterStatementInput = z.input<typeof registerStatementSchema>;
export type ParsedRegisterStatement = z.output<typeof registerStatementSchema>;

/** The other side of a 振替 (15 §8): a pending line, a posted transfer entry, or just a wallet. */
export interface StatementCounterpart {
  kind: "txn" | "entry" | "wallet";
  id: string;
}

/** 振替 of a statement line: `txn:<id>` / `entry:<id>` / `wallet:<id>` (15 §1, §8). */
export const transferStatementSchema = z.object({
  counterpart: fromText("相手", (text): Conversion<StatementCounterpart> => {
    if (text === "") return problem("相手を選んでください");
    const match = /^(txn|entry|wallet):(\S{1,64})$/.exec(text);
    const kind = match?.[1];
    const id = match?.[2];
    if (!id || (kind !== "txn" && kind !== "entry" && kind !== "wallet")) {
      return problem("相手が正しくありません");
    }
    return ok({ kind, id });
  }),
  /** Only with `wallet:` (paid by the paying wallet, 11 §4.3). */
  fee: optionalPositiveYen("手数料"),
  /** Empty → 「振替 <出金側> → <入金側>」. */
  description: optionalText("摘要", 200),
  ruleId: optionalIdField("ルール"),
});
export type TransferStatementInput = z.input<typeof transferStatementSchema>;
export type ParsedTransferStatement = z.output<typeof transferStatementSchema>;

/** 無視 (15 §1): the reason is optional. */
export const ignoreStatementSchema = z.object({
  reason: optionalText("理由", 200),
  ruleId: optionalIdField("ルール"),
});
export type IgnoreStatementInput = z.input<typeof ignoreStatementSchema>;

/** 未処理に戻す: the reason is required when an entry is voided (checked by the repository). */
export const reopenStatementSchema = z.object({
  reason: optionalText("理由", 500),
  expectedJournalEntryId: idField("仕訳").nullable().optional(),
});
export type ReopenStatementInput = z.input<typeof reopenStatementSchema>;

/** メモ of a statement line (any state; never written to the entry). */
export const statementNoteSchema = z.object({ note: optionalText("メモ", 500) });
export type StatementNoteInput = z.input<typeof statementNoteSchema>;

// ---------------------------------------------------------------------------
// ルール (15 §10)
// ---------------------------------------------------------------------------

const ruleSignField = orNull(
  fromText("符号", (text): Conversion<RuleSign | null> => {
    if (text === "" || text === "both") return ok(null);
    if (text === "in" || text === "out") return ok(text);
    return problem("符号が正しくありません");
  }),
);

const ruleRegexField = orNull(
  fromText("正規表現", (text): Conversion<string | null> => {
    if (text === "") return ok(null);
    if (text.length > RULE_REGEX_MAX_LENGTH) {
      return problem(`正規表現は ${RULE_REGEX_MAX_LENGTH} 文字以内にしてください`);
    }
    if (!isValidRuleRegex(text)) return problem("正規表現が正しくありません");
    return ok(text);
  }),
);

/** 条件 of a rule: at least one, all AND. Amounts are |金額| in whole yen. */
export const ruleMatchSchema = z
  .object({
    descriptionContains: optionalText("摘要に含む", 100),
    descriptionRegex: ruleRegexField,
    counterpartyContains: optionalText("振込人に含む", 100),
    nihoAppCategory: optionalText("NIHO アプリの区分キー", 128),
    amountMin: optionalPositiveYen("金額の下限"),
    amountMax: optionalPositiveYen("金額の上限"),
    sign: ruleSignField,
  })
  .superRefine((match, ctx) => {
    if (match.amountMin !== null && match.amountMax !== null && match.amountMin > match.amountMax) {
      ctx.addIssue({
        code: "custom",
        path: ["amountMax"],
        message: "金額の上限は下限以上にしてください",
      });
    }
    const conditions = [
      match.descriptionContains,
      match.descriptionRegex,
      match.counterpartyContains,
      match.nihoAppCategory,
      match.amountMin,
      match.amountMax,
      match.sign,
    ];
    if (conditions.every((value) => value === null)) {
      ctx.addIssue({
        code: "custom",
        path: ["descriptionContains"],
        message: "条件を 1 つ以上入れてください",
      });
    }
  })
  .transform(({ nihoAppCategory, ...match }): RuleMatch =>
    nihoAppCategory ? { ...match, nihoAppCategory } : match,
  );
export type RuleMatchInput = z.input<typeof ruleMatchSchema>;

/** 動作 of a rule; the fields another mode does not use are dropped. */
export const ruleActionSchema = z
  .object({
    mode: enumField("動作", RULE_MODES),
    splitTemplateId: optionalIdField("分割のテンプレート"),
    accountId: optionalIdField("科目"),
    taxCategoryCode: optionalTaxCategoryCodeField(),
    partnerId: optionalIdField("取引先"),
    segmentId: optionalIdField("セグメント"),
    descriptionTemplate: optionalText("摘要の雛形", 200),
    transferToWalletId: optionalIdField("相手口座"),
    ignoredReason: optionalText("理由", 200),
  })
  .superRefine((action, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (action.splitTemplateId) {
      if (
        action.mode !== "suggest" ||
        action.accountId ||
        action.taxCategoryCode ||
        action.partnerId ||
        action.segmentId ||
        action.descriptionTemplate ||
        action.transferToWalletId ||
        action.ignoredReason
      ) {
        issue("splitTemplateId", "分割のテンプレートと他の動作は同時に指定できません");
      }
      return;
    }
    switch (action.mode) {
      case "register":
        if (!action.accountId) issue("accountId", "科目を選んでください");
        if (!action.taxCategoryCode) issue("taxCategoryCode", "税区分を選んでください");
        return;
      case "suggest":
        if (
          !action.accountId &&
          !action.taxCategoryCode &&
          !action.partnerId &&
          !action.segmentId
        ) {
          issue("accountId", "科目・税区分・取引先・セグメントのどれかを入れてください");
        }
        return;
      case "transfer":
        if (!action.transferToWalletId) issue("transferToWalletId", "相手口座を選んでください");
        return;
      case "ignore":
        return;
    }
  })
  .transform((action): RuleAction => {
    const fields = action.mode === "register" || action.mode === "suggest";
    return {
      mode: action.mode,
      ...(action.splitTemplateId ? { splitTemplateId: action.splitTemplateId } : {}),
      accountId: fields ? action.accountId : null,
      taxCategoryCode: fields ? action.taxCategoryCode : null,
      partnerId: fields ? action.partnerId : null,
      segmentId: fields ? action.segmentId : null,
      descriptionTemplate: fields ? action.descriptionTemplate : null,
      transferToWalletId: action.mode === "transfer" ? action.transferToWalletId : null,
      ignoredReason: action.mode === "ignore" ? action.ignoredReason : null,
    };
  });
export type RuleActionInput = z.input<typeof ruleActionSchema>;

/** 優先度: an integer from −100 to 100; empty → 0. */
const rulePriorityField = fromText("優先度", (text): Conversion<number> => {
  if (text === "") return ok(0);
  const normalized = toHalfWidthDigits(text).replace(/^[−－]/, "-");
  if (!/^[-+]?\d+$/.test(normalized)) return problem("優先度は整数で入力してください");
  const value = Number(normalized);
  if (value < -100 || value > 100) return problem("優先度は -100〜100 にしてください");
  return ok(value);
});

const ruleFields = {
  /** Empty → the match summary is the display name. */
  name: optionalText("名前", 50),
  /** Empty → every wallet. */
  walletId: optionalIdField("口座"),
  match: ruleMatchSchema,
  action: ruleActionSchema,
  /** Left out → off. */
  autoPost: booleanField("自動登録").optional(),
  /** Left out → 0. */
  priority: rulePriorityField.optional(),
};

/** ルールを追加 (15 §10). A 候補 rule never posts by itself (`autoPost` is forced off). */
export const ruleCreateSchema = z.object(ruleFields).transform((rule) => ({
  ...rule,
  autoPost: rule.action.mode === "suggest" ? false : rule.autoPost === true,
  priority: rule.priority ?? 0,
}));
export type RuleCreateInput = z.input<typeof ruleCreateSchema>;
export type ParsedRuleCreate = z.output<typeof ruleCreateSchema>;

/** ルールの編集: only the given keys change (`match` / `action` are replaced as a whole). */
export const ruleUpdateSchema = z.object({
  name: ruleFields.name.optional(),
  walletId: ruleFields.walletId.optional(),
  match: ruleMatchSchema.optional(),
  action: ruleActionSchema.optional(),
  autoPost: ruleFields.autoPost,
  priority: ruleFields.priority,
});
export type RuleUpdateInput = z.input<typeof ruleUpdateSchema>;
export type ParsedRuleUpdate = z.output<typeof ruleUpdateSchema>;

// ---------------------------------------------------------------------------
// Documents (証憑, 13-documents §8.3)
// ---------------------------------------------------------------------------

/** Whole yen, 0 or more; empty → `null`. Accepts `3980`, `3,980`, full-width digits and bigint. */
export function optionalNonNegativeYen(label: string) {
  return orNull(
    fromText(label, (text): Conversion<Money | null> => {
      if (text === "") return ok(null);
      const amount = parseYenInput(text);
      if (amount === null) return problem(`${label}は 0 以上の円の整数で入力してください`);
      return ok(amount);
    }),
  );
}

/** One of `values`; empty → `null` (e.g. 「すべて」 in a select). */
export function optionalEnumField<const T extends readonly [string, ...string[]]>(
  label: string,
  values: T,
) {
  return orNull(
    fromText(label, (text): Conversion<T[number] | null> => {
      if (text === "") return ok(null);
      if (!(values as readonly string[]).includes(text)) return problem(`${label}を選んでください`);
      return ok(text as T[number]);
    }),
  );
}

/** One of `values`; a missing key, `null` or "" → `fallback`. */
function enumWithDefault<const T extends readonly [string, ...string[]]>(
  label: string,
  values: T,
  fallback: T[number],
) {
  return fromText(label, (text): Conversion<T[number]> => {
    if (text === "") return ok(fallback);
    if (!(values as readonly string[]).includes(text)) return problem(`${label}を選んでください`);
    return ok(text as T[number]);
  })
    .optional()
    .transform((value): T[number] => value ?? fallback);
}

/** SHA-256 of the file: 64 hex digits, normalized to lower case. */
const sha256Field = fromText("SHA-256", (text) => {
  const value = text.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(value)) {
    return problem("ファイルの SHA-256 が正しくありません。ファイルを選び直してください");
  }
  return ok(value);
});

/** An accepted MIME type (`normalizeDocumentMime` turns the browser's type into one). */
const documentMimeField = fromText("形式", (text): Conversion<DocumentMime> => {
  if (!isAcceptedDocumentMime(text)) {
    return problem(
      "この形式のファイルは保存できません。画像（JPEG・PNG・WebP・HEIC）・PDF・CSV を選んでください",
    );
  }
  return ok(text);
});

const documentByteSizeField = fromText("大きさ", (text): Conversion<number> => {
  if (!/^\d+$/.test(text)) {
    return problem("ファイルの大きさが正しくありません。ファイルを選び直してください");
  }
  const size = Number(text);
  if (size === 0)
    return problem("空のファイルは保存できません。中身のあるファイルを選んでください");
  if (size > DOCUMENT_MAX_BYTES) {
    return problem("ファイルは 20 MB までです。小さくしてから選び直してください");
  }
  return ok(size);
});

/** The stored file as the browser describes it (checked again against the bytes on completion). */
export const documentFileSchema = z.object({
  sha256: sha256Field,
  mime: documentMimeField,
  byteSize: documentByteSizeField,
  originalName: optionalText("ファイル名", 200),
  source: enumField("保存の方法", DOCUMENT_SOURCES),
});
export type DocumentFileInput = z.input<typeof documentFileSchema>;

/** Where the file is stored (`documents/<yyyy>/<mm>/<ulid>.<ext>`). */
const storageKeyField = requiredText("保存先", 500);

/** The search items required by 電子帳簿保存法 (date, amount, partner) and the rest of the form. */
const documentItemFields = {
  txnDate: optionalDate("取引年月日"),
  amount: optionalNonNegativeYen("金額"),
  /** A partner of the master; when set, the free-text name is cleared. */
  partnerId: optionalIdField("取引先"),
  /** Free-text name (「その他」) when the partner is not in the master. */
  partnerName: optionalText("取引先名", 200),
  invoiceRegistrationNumber: optionalInvoiceRegistrationNumber,
  note: optionalText("メモ", 1000),
};

/** Omitted keys are left as they are (update) or inherited (replacement). */
const documentItemPatchFields = {
  evidenceNumber: optionalText("先方番号", 100).optional(),
  evidenceReference: optionalText("参照している番号", 100).optional(),
  evidenceIssuerName: optionalText("採番者", 200).optional(),
  kind: enumField("種別", DOCUMENT_KINDS).optional(),
  txnDate: documentItemFields.txnDate.optional(),
  amount: documentItemFields.amount.optional(),
  partnerId: documentItemFields.partnerId.optional(),
  partnerName: documentItemFields.partnerName.optional(),
  invoiceRegistrationNumber: documentItemFields.invoiceRegistrationNumber.optional(),
  note: documentItemFields.note.optional(),
};

export const documentRegisterSchema = documentFileSchema.extend({
  mailAttachmentOnly: z.boolean().default(false),
  storageKey: storageKeyField,
  /** Defaults to 領収書. */
  kind: enumWithDefault("種別", DOCUMENT_KINDS, "receipt"),
  ...documentItemFields,
});
export type DocumentRegisterInput = z.input<typeof documentRegisterSchema>;

/** The items edited on the detail screen (13 §4). Omitted keys are left as they are. */
export const documentUpdateSchema = z.object({
  id: idField("証憑"),
  ...documentItemPatchFields,
});
export type DocumentUpdateInput = z.input<typeof documentUpdateSchema>;

export const documentVoidSchema = z.object({
  id: idField("証憑"),
  reason: requiredText("理由", 200),
});
export type DocumentVoidInput = z.input<typeof documentVoidSchema>;

/** A new file for a document; items given in `replacement` win over the inherited ones. */
export const documentReplaceSchema = z.object({
  id: idField("差し替える証憑"),
  reason: requiredText("理由", 200),
  replacement: documentFileSchema.extend({
    storageKey: storageKeyField,
    ...documentItemPatchFields,
  }),
});
export type DocumentReplaceInput = z.input<typeof documentReplaceSchema>;

export const documentLinkSchema = z.object({
  kind: enumField("紐づける先", DOCUMENT_LINK_KINDS),
  id: idField("紐づける先"),
  documentId: idField("証憑"),
});
export type DocumentLinkInput = z.input<typeof documentLinkSchema>;

/**
 * The list's search form (13 §3.2; URL search parameters are the source). Conditions are ANDed.
 * `tab` stays `null` when not given: the list defaults to the inbox, the index CSV to all.
 */
export const documentSearchSchema = z
  .object({
    tab: optionalEnumField("タブ", DOCUMENT_TABS),
    from: optionalDate("取引年月日の始まり"),
    to: optionalDate("取引年月日の終わり"),
    amountMin: optionalNonNegativeYen("金額の下限"),
    amountMax: optionalNonNegativeYen("金額の上限"),
    /** Part of the partner's name (the master's or the free-text one). */
    partner: optionalText("取引先", 200),
    kind: optionalEnumField("種類", DOCUMENT_KINDS),
    status: optionalEnumField("状態", DOCUMENT_GALLERY_STATUSES),
    /** Part of the file name, the note or the partner's name. */
    q: optionalText("キーワード", 200),
    page: optionalIntegerInRange("ページ", 1, 100_000).transform((value) => value ?? 1),
  })
  .superRefine((value, ctx) => {
    if (value.from !== null && value.to !== null && value.from > value.to) {
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: "取引年月日の終わりは始まりと同じ日か、それより後にしてください",
      });
    }
    if (value.amountMin !== null && value.amountMax !== null && value.amountMin > value.amountMax) {
      ctx.addIssue({
        code: "custom",
        path: ["amountMax"],
        message: "金額の上限は下限と同じか、それより大きくしてください",
      });
    }
  });
export type DocumentSearchInput = z.input<typeof documentSearchSchema>;
export type DocumentSearchFilters = z.output<typeof documentSearchSchema>;

/** 設定 › 証憑の規程 (13 §5). Empty 管理責任者 → 代表者, empty 処理責任者 → 管理責任者. */
export const recordsPolicySchema = z.object({
  effectiveOn: requiredDate("施行日"),
  manager: optionalText("管理責任者", 100),
  operator: optionalText("処理責任者", 100),
  /** `POLICY_VERSION` of the text that is put in force. */
  version: requiredText("版", 50),
});
export type RecordsPolicyInput = z.input<typeof recordsPolicySchema>;

// ---------------------------------------------------------------------------
// 給与 (22-payroll §5.6・§6)
// ---------------------------------------------------------------------------

/** Whole yen, 0 or more. Empty → `emptyAs` when given, otherwise 「…を入力してください」. */
export function nonNegativeYen<Empty = Money>(label: string, options: { emptyAs?: Empty } = {}) {
  return fromText(label, (text): Conversion<Money | Empty> => {
    if (text === "") {
      return options.emptyAs === undefined
        ? problem(`${label}を入力してください`)
        : ok(options.emptyAs);
    }
    const amount = parseYenInput(text);
    if (amount === null) return problem(`${label}は 0 円以上の円の整数で入力してください`);
    return ok(amount);
  });
}

/** Whole yen, negative allowed (a correction); empty → 0. */
export function signedYenOrZero(label: string) {
  return fromText(label, (text): Conversion<Money> => {
    if (text === "") return ok(0n);
    const amount = parseYenInput(text, { allowNegative: true });
    if (amount === null)
      return problem(`${label}は円の整数で入力してください（マイナスも入れられます）`);
    return ok(amount);
  });
}

/** A month as `YYYY-MM`. */
export function yearMonthField(label: string) {
  return fromText(label, (text): Conversion<YearMonth> => {
    if (text === "") return problem(`${label}を入力してください`);
    if (!isYearMonth(text)) return problem(`${label}は 2026-12 の形にしてください`);
    return ok(text);
  });
}

export const EMPLOYEE_KINDS = ["officer", "employee"] as const;
export const EMPLOYEE_TAX_COLUMNS = ["kou", "otsu"] as const;

const employeeFields = {
  payType: z.enum(["monthly", "daily", "hourly"]).default("monthly"),
  unitPay: optionalPositiveYen("単価").default(null),
  dailyWorkMinutes: optionalIntegerInRange("1 日の所定労働時間", 1, 1440).default(null),
  shortTime: z.enum(SHORT_TIME_CATEGORIES).optional(),
  commuteMethod: z.enum(COMMUTE_METHODS).optional(),
  commuteKm: fromText("片道の距離", (raw) => {
    const text = raw.normalize("NFKC");
    return !text
      ? ok(null)
      : /^\d{1,5}(?:\.\d{1,3})?$/.test(text)
        ? ok(Number(text))
        : problem("片道の距離は小数第 3 位までの km で入力してください");
  }).optional(),
  commuteFare: nonNegativeYen("運賃", { emptyAs: null }).optional(),
  commuteParking: nonNegativeYen("駐車場の料金", { emptyAs: 0n }).optional(),
  commuteToll: nonNegativeYen("有料道路の料金", { emptyAs: 0n }).optional(),
  commuteDaily: booleanField("通勤手当の単位").default(false),
  name: requiredText("名前", 100),
  kind: enumField("区分", EMPLOYEE_KINDS),
  birthDate: requiredDate("生年月日"),
  basePay: nonNegativeYen("課税支給"),
  commuteAllowance: nonNegativeYen("通勤手当", { emptyAs: 0n }),
  socialInsured: booleanField("社会保険"),
  insuredFrom: optionalDate("資格取得日"),
  healthSmr: optionalPositiveYen("標準報酬月額（健康保険）"),
  pensionSmr: optionalPositiveYen("標準報酬月額（厚生年金）"),
  employmentInsured: booleanField("雇用保険"),
  taxColumn: enumField("源泉徴収の区分", EMPLOYEE_TAX_COLUMNS),
  dependents: integerInRange("扶養親族等の数", 0, 99),
  residentTax: nonNegativeYen("住民税", { emptyAs: 0n }),
  /** 退職日 (22-payroll §12.3); empty = 在職. */
  leftOn: optionalDate("退職日"),
  hiredOn: optionalDate("入社日・就任日").optional(),
};

type EmployeeFieldsOutput = z.output<z.ZodObject<typeof employeeFields>>;

/** 役員は雇用保険なし; 社会保険ありなら資格取得日と標準報酬月額 2 つが要る (22-payroll §5.1). */
function refineEmployee(value: EmployeeFieldsOutput, ctx: z.RefinementCtx): void {
  const { commuteMethod } = value;
  if (
    (commuteMethod === "transit" || commuteMethod === "both") &&
    (value.commuteFare === null || value.commuteFare === undefined)
  )
    ctx.addIssue({ code: "custom", path: ["commuteFare"], message: "運賃を入力してください" });
  if (
    (commuteMethod === "vehicle" || commuteMethod === "both") &&
    (value.commuteKm === null || value.commuteKm === undefined)
  )
    ctx.addIssue({ code: "custom", path: ["commuteKm"], message: "片道の距離を入力してください" });
  if (value.payType === "monthly") {
    if (value.unitPay !== null || value.dailyWorkMinutes !== null || value.commuteDaily)
      ctx.addIssue({
        code: "custom",
        path: ["payType"],
        message: "月給では単価と所定時間を空にし、通勤手当を月額にしてください",
      });
  } else {
    if (value.kind === "officer")
      ctx.addIssue({ code: "custom", path: ["payType"], message: "役員は月給にしてください" });
    if (!value.unitPay)
      ctx.addIssue({ code: "custom", path: ["unitPay"], message: "単価は 1 円以上にしてください" });
    if (!value.dailyWorkMinutes)
      ctx.addIssue({
        code: "custom",
        path: ["dailyWorkMinutes"],
        message: "1 日の所定労働時間を入力してください",
      });
  }
  if (
    value.hiredOn &&
    (value.hiredOn <= value.birthDate || (value.leftOn && value.hiredOn > value.leftOn))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["hiredOn"],
      message: "入社日・就任日は生年月日より後で、退職日以前にしてください",
    });
  }
  if (value.leftOn !== null && value.leftOn <= value.birthDate) {
    ctx.addIssue({
      code: "custom",
      path: ["leftOn"],
      message: "退職日は生年月日より後の日付にしてください",
    });
  }
  if (value.kind === "officer" && value.employmentInsured) {
    ctx.addIssue({
      code: "custom",
      path: ["employmentInsured"],
      message: "役員は雇用保険の被保険者になりません。雇用保険を「なし」にしてください",
    });
  }
  if (!value.socialInsured) return;
  const required = [
    ["insuredFrom", value.insuredFrom, "資格取得日"],
    ["healthSmr", value.healthSmr, "標準報酬月額（健康保険）"],
    ["pensionSmr", value.pensionSmr, "標準報酬月額（厚生年金）"],
  ] as const;
  for (const [path, field, label] of required) {
    if (field === null) {
      ctx.addIssue({
        code: "custom",
        path: [path],
        message: `社会保険ありのときは${label}を入力してください`,
      });
    }
  }
}

/** Without social insurance the 資格取得日 and 標準報酬月額 are not kept. */
function normalizeEmployee<T extends EmployeeFieldsOutput>(value: T) {
  return {
    ...value,
    ...(value.commuteMethod === undefined
      ? {}
      : {
          commuteFare:
            value.commuteMethod === "transit" || value.commuteMethod === "both"
              ? (value.commuteFare ?? 0n)
              : 0n,
          commuteKm:
            value.commuteMethod === "vehicle" || value.commuteMethod === "both"
              ? (value.commuteKm ?? 0)
              : 0,
          commuteParking:
            value.commuteMethod === "vehicle" || value.commuteMethod === "both"
              ? (value.commuteParking ?? 0n)
              : 0n,
          commuteToll:
            value.commuteMethod === "vehicle" || value.commuteMethod === "both"
              ? (value.commuteToll ?? 0n)
              : 0n,
        }),
    insuredFrom: value.socialInsured ? value.insuredFrom : null,
    healthSmr: value.socialInsured ? value.healthSmr : null,
    pensionSmr: value.socialInsured ? value.pensionSmr : null,
    dependents: value.dependents,
  };
}

/** 従業員の追加 (22-payroll §6.2). */
export const employeeCreateSchema = z
  .object(employeeFields)
  .superRefine(refineEmployee)
  .transform(normalizeEmployee);
export type EmployeeCreateInput = z.input<typeof employeeCreateSchema>;
export type ParsedEmployeeInput = z.output<typeof employeeCreateSchema>;

/** 従業員の変更: every field is sent again (the Sheet edits the whole row). */
export const employeeUpdateSchema = z
  .object({ id: idField("従業員"), ...employeeFields })
  .superRefine(refineEmployee)
  .transform(normalizeEmployee);
export type EmployeeUpdateInput = z.input<typeof employeeUpdateSchema>;

/** One person of a pay run: what the screen lets change (master data comes from the database). */
export const payrollRunItemSchema = z
  .object({
    employeeId: idField("従業員"),
    allowances: z
      .array(
        z.object({
          id: idField("手当・控除"),
          amount: nonNegativeYen("変動の額", { emptyAs: 0n }),
        }),
      )
      .max(100)
      .default([]),
    taxablePay: nonNegativeYen("課税支給").nullable(),
    salaryCorrection: signedYenOrZero("課税支給の訂正").default(0n),
    /** Empty is not 0: a daily allowance without attendance has to be typed in. */
    commuteAllowance: nonNegativeYen("通勤手当", { emptyAs: null }),
    residentTax: nonNegativeYen("住民税", { emptyAs: 0n }),
    incomeTaxAdjustment: signedYenOrZero("源泉所得税の調整"),
    socialInsuranceAdjustment: signedYenOrZero("社会保険料の調整"),
    adjustmentNote: optionalText("調整のメモ", 200),
  })
  .superRefine((value, ctx) => {
    const adjusted =
      value.salaryCorrection !== 0n ||
      value.incomeTaxAdjustment !== 0n ||
      value.socialInsuranceAdjustment !== 0n;
    if (adjusted && value.adjustmentNote === null) {
      ctx.addIssue({
        code: "custom",
        path: ["adjustmentNote"],
        message: "調整したときは、何を直したかをメモに書いてください",
      });
    }
  })
  .transform((value) => ({
    ...value,
    adjustmentNote:
      value.salaryCorrection !== 0n ||
      value.incomeTaxAdjustment !== 0n ||
      value.socialInsuranceAdjustment !== 0n
        ? value.adjustmentNote
        : null,
  }));
export type PayrollRunItemFormInput = z.input<typeof payrollRunItemSchema>;

const tableIdText = z.string().trim().min(1).max(100);

/** The table versions the preview used: the confirmation then computes with the same ones. */
export const payrollTableIdsSchema = z.object({
  withholding: tableIdText,
  kenpo: tableIdText,
  pension: tableIdText,
  employment: tableIdText.nullable(),
});

/** The totals the owner confirmed (the preview's): the confirmation is refused when they differ. */
export const payrollExpectedSchema = z.object({
  grossPay: signedYenOrZero("総支給の合計"),
  netPay: signedYenOrZero("差引支給の合計"),
  employerTotal: signedYenOrZero("会社負担の合計"),
});

function payrollRunItems<T extends z.ZodType>(item: T) {
  return z
    .array(item, { error: "従業員ごとの入力の形式が正しくありません" })
    .min(1, { error: "支給する従業員がいません。従業員を追加してください" })
    .max(100, { error: "従業員は 100 人までです" });
}

/** 支給の計算 → 確定 (22-payroll §6.3). */
export const payrollRunSchema = z.object({
  payMonth: yearMonthField("支給月"),
  daysOff: z.array(z.number().int().min(1).max(31)).max(31).default([]),
  extraWorkdays: z.array(z.number().int().min(1).max(31)).max(31).default([]),
  expectedDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  paymentDate: requiredDate("支払日"),
  wageCutoffDate: optionalDate("賃金締切日").optional(),
  premiumTiming: enumField("社会保険料の控除", PREMIUM_TIMINGS),
  /** Empty → 未払金〔給与〕. */
  payFromWalletId: optionalIdField("支払元"),
  withholdingSpecialDue: booleanField("源泉所得税の納期の特例"),
  residentTaxSpecialDue: booleanField("住民税の納期の特例"),
  items: payrollRunItems(payrollRunItemSchema),
  tableIds: payrollTableIdsSchema.nullish().transform((value) => value ?? null),
  expected: payrollExpectedSchema.nullish().transform((value) => value ?? null),
});
// Match the roster even when a row's amounts fail validation.
export const payrollRunPreviewSchema = payrollRunSchema.extend({
  items: payrollRunItems(
    z.looseObject({ employeeId: idField("従業員") }).transform((row) => {
      const parsed = payrollRunItemSchema.safeParse(row);
      return parsed.success
        ? parsed.data
        : { employeeId: row.employeeId, issues: parsed.error.issues };
    }),
  ),
});
export type ParsedPayrollPreview = z.output<typeof payrollRunPreviewSchema>;
export type PayrollRunInput = z.input<typeof payrollRunSchema>;
export type ParsedPayrollRun = z.output<typeof payrollRunSchema>;

/** 納付を登録 (22-payroll §5.4・§6.6). `amount` empty → the scheduled amount. */
export const payrollPaymentSchema = z.object({
  calendarItemId: idField("納付予定"),
  walletId: idField("支払元の口座"),
  paymentDate: requiredDate("納付日"),
  amount: optionalPositiveYen("納付額"),
});
export type PayrollPaymentInput = z.input<typeof payrollPaymentSchema>;
export type ParsedPayrollPayment = z.output<typeof payrollPaymentSchema>;

// ---------------------------------------------------------------------------
// Reading of documents and the registry lookup (20-reader §5・§7)
// ---------------------------------------------------------------------------

/** The items of the proposal (20-reader §10.1), in the order of the screen. */
export const READING_PROPOSAL_FIELDS = [
  "kind",
  "txnDate",
  "amount",
  "partner",
  "invoiceRegistrationNumber",
  "note",
] as const;
export type ReadingProposalField = (typeof READING_PROPOSAL_FIELDS)[number];

/** 読み取る (20-reader §5.1). */
export const documentReadingSchema = z.object({ documentId: idField("証憑") });
export type DocumentReadingInput = z.input<typeof documentReadingSchema>;

/** 提案を保存 (§5.4): the chosen items; their values come from the stored reading, not the client. */
export const documentReadingApplySchema = z.object({
  documentId: idField("証憑"),
  fields: z
    .array(enumField("項目", READING_PROPOSAL_FIELDS), {
      error: "保存する項目の形式が正しくありません",
    })
    .min(1, { error: "保存する項目を選んでください" })
    .refine((fields) => new Set(fields).size === fields.length, {
      error: "同じ項目が重複しています",
    }),
});
export type DocumentReadingApplyInput = z.input<typeof documentReadingApplySchema>;

/** 照合する (§7.3): every checkable partner, or only `partnerIds`. */
export const partnerRegistryCheckSchema = z.object({
  partnerIds: z
    .array(idField("取引先"), { error: "取引先の形式が正しくありません" })
    .max(10_000, { error: "取引先が多すぎます" })
    .optional(),
});
export type PartnerRegistryCheckInput = z.input<typeof partnerRegistryCheckSchema>;

// ---------------------------------------------------------------------------
// 決算 (16-year-end)
// ---------------------------------------------------------------------------

/** Whole yen, negative allowed (a refund), required. */
export function requiredSignedYen(label: string) {
  return fromText(label, (text): Conversion<Money> => {
    if (text === "") return problem(`${label}を入力してください`);
    const amount = parseYenInput(text, { allowNegative: true });
    if (amount === null) return problem(`${label}は円の整数で入力してください`);
    return ok(amount);
  });
}

/**
 * 決算整理を始める / やめる、締める / 締めを戻す (§1.1). The reason is required to cancel and to reopen
 * (checked by the transition, which names the field `reason`).
 */
export const yearEndTransitionSchema = z.object({ reason: optionalText("理由", 500) });
export type YearEndTransitionInput = z.input<typeof yearEndTransitionSchema>;

/** 「照合した」「確認した」 of the checklist (§3). */
export const YEAR_END_CHECK_KEYS = ["balances", "accruals", "corporate_tax"] as const;
export type YearEndCheckKey = (typeof YEAR_END_CHECK_KEYS)[number];

export const yearEndCheckSchema = z.object({
  key: enumField("確認の項目", YEAR_END_CHECK_KEYS),
  checked: booleanField("確認"),
});
export type YearEndCheckInput = z.input<typeof yearEndCheckSchema>;

/** 減価償却の計上: every asset with an amount for the year, or the given ones. */
export const postDepreciationSchema = z.object({
  assetIds: z
    .preprocess(
      (value): unknown =>
        value === undefined || value === null || value === "" ? undefined : value,
      z
        .array(z.string({ error: "固定資産が正しくありません" }).min(1).max(64), {
          error: "固定資産が正しくありません",
        })
        .max(500),
    )
    .optional(),
});
export type PostDepreciationInput = z.input<typeof postDepreciationSchema>;

/** 繰延資産の償却 (§6): 5 年 (default) or 全額. */
export const deferredAmortizationSchema = z.object({
  accountId: idField("科目"),
  mode: enumField("償却の額", DEFERRED_AMORTIZATION_MODES),
});
export type DeferredAmortizationInput = z.input<typeof deferredAmortizationSchema>;

/** 決算整理仕訳の登録 (§7). The reversal into the next year defaults to on. */
export const inventoryEntrySchema = z.object({
  ending: nonNegativeYen("期末の商品"),
  memo: optionalText("棚卸表の保管場所", 160),
});
export type InventoryEntryInput = z.input<typeof inventoryEntrySchema>;

export const accrualEntrySchema = z.object({
  type: enumField("種類", ACCRUAL_TYPES),
  plAccountId: idField("科目"),
  amount: positiveYen("金額"),
  segmentId: optionalIdField("セグメント"),
  description: optionalText("摘要", 200),
  reverse: z
    .preprocess((value) => (value === undefined ? true : value), booleanField("翌期首に振り戻す"))
    .optional()
    .transform((value) => value ?? true),
});
export type AccrualEntryInput = z.input<typeof accrualEntrySchema>;

/** 消費税の精算 (§8): 納付税額, negative for a refund. */
export const consumptionTaxSettlementSchema = z.object({
  payable: requiredSignedYen("納付税額"),
});
export type ConsumptionTaxSettlementInput = z.input<typeof consumptionTaxSettlementSchema>;

/** 法人税等の計上 (§9). */
export const corporateTaxEntrySchema = z.object({ amount: positiveYen("計上額") });
export type CorporateTaxEntryInput = z.input<typeof corporateTaxEntrySchema>;

/** 決算整理仕訳の取消 (§1.2). */
export const yearEndVoidSchema = z.object({ reason: requiredText("理由", 500) });
export type YearEndVoidInput = z.input<typeof yearEndVoidSchema>;

const carriedAssetFields = {
  carriedAccumulated: optionalNonNegativeYen("期首の償却累計額"),
  carriedRevisedBase: optionalPositiveYen("改定取得価額"),
  monthsBefore: optionalIntegerInRange("経過月数", 0, 120000),
  annualAmount: optionalNonNegativeYen("年額"),
};
const fixedAssetFields = {
  ...carriedAssetFields,
  name: requiredText("名称", 100),
  inServiceDate: optionalDate("使い始めた日"),
  method: enumField("償却方法", ALL_DEPRECIATION_METHODS),
  /** Checked against the method by `checkDepreciationChoice` (2–50 for 定額・定率). */
  usefulLifeYears: optionalIntegerInRange("耐用年数", 0, 999),
  segmentId: optionalIdField("セグメント"),
  note: optionalText("メモ", 500),
};

const expenseAssetCommon = z.object({
  accountId: idField("固定資産の科目"),
  name: fixedAssetFields.name,
  inServiceDate: requiredDate("使い始めた日"),
});

export const expenseAssetDecisionSchema = z.discriminatedUnion("kind", [
  expenseAssetCommon.extend({ kind: z.literal("special"), confirmed: z.literal(true) }),
  expenseAssetCommon.extend({ kind: z.literal("lump") }),
  expenseAssetCommon.extend({
    kind: z.literal("life"),
    life: optionalIntegerInRange("耐用年数", 2, 50),
  }),
  z
    .object({
      kind: z.literal("keep"),
      reason: z.enum(["bulk", "repair", "other"]),
      other: optionalText("消耗品の理由", 200),
    })
    .refine((value) => value.reason !== "other" || value.other !== null, {
      message: "消耗品の理由を入力してください",
    }),
]);

export type ExpenseAssetDecision = z.input<typeof expenseAssetDecisionSchema>;

/** 取得の仕訳から (§5.1): a debit line of a posted entry on a depreciable account. */
export const fixedAssetFromEntrySchema = z.object({
  source: z.literal("entry"),
  entryId: idField("取得の仕訳"),
  accountId: idField("科目"),
  cost: positiveYen("取得価額"),
  ...fixedAssetFields,
});

/** 仕訳も一緒に登録 (§5.1): a 支出 (S3) on the asset's account, posted in the same transaction. */
export const fixedAssetPurchaseSchema = z.object({
  source: z.literal("purchase"),
  counterpart: counterpartField("支払元"),
  entryDate: requiredDate("日付"),
  amount: positiveYen("金額"),
  taxCategoryCode: taxCategoryCodeField(),
  accountId: idField("科目"),
  partnerId: optionalIdField("取引先"),
  ...fixedAssetFields,
});

export const carriedFixedAssetSchema = z.object({
  source: z.literal("carried"),
  acquisitionDate: requiredDate("取得日"),
  accountId: idField("科目"),
  cost: positiveYen("取得価額"),
  isDepreciableAssetTaxed: z.boolean().optional(),
  ...fixedAssetFields,
});

export const carriedDeferredAssetSchema = z.object({
  accountId: idField("科目"),
  paidOn: requiredDate("支出した日"),
  cost: positiveYen("元の額"),
  amortized: nonNegativeYen("期首までの償却額"),
});
export type CarriedDeferredAssetInput = z.input<typeof carriedDeferredAssetSchema>;

export const fixedAssetRegisterSchema = z.discriminatedUnion(
  "source",
  [fixedAssetFromEntrySchema, fixedAssetPurchaseSchema, carriedFixedAssetSchema],
  { error: "登録の方法が正しくありません。画面を読み込み直してください" },
);
export type FixedAssetRegisterInput = z.input<typeof fixedAssetRegisterSchema>;
export type ParsedFixedAssetRegister = z.output<typeof fixedAssetRegisterSchema>;

/**
 * 編集 (§5.2). Omitted keys are left as they are. 取得価額・取得日・科目・償却方法・耐用年数 change only
 * while the asset has no depreciation or disposal entry (checked by `updateFixedAsset`).
 */
export const fixedAssetUpdateSchema = z.object({
  carriedAccumulated: carriedAssetFields.carriedAccumulated.optional(),
  carriedRevisedBase: carriedAssetFields.carriedRevisedBase.optional(),
  monthsBefore: carriedAssetFields.monthsBefore.optional(),
  annualAmount: carriedAssetFields.annualAmount.optional(),
  name: fixedAssetFields.name.optional(),
  segmentId: fixedAssetFields.segmentId.optional(),
  note: fixedAssetFields.note.optional(),
  accountId: idField("科目").optional(),
  acquisitionDate: requiredDate("取得日").optional(),
  cost: positiveYen("取得価額").optional(),
  method: fixedAssetFields.method.optional(),
  usefulLifeYears: fixedAssetFields.usefulLifeYears.optional(),
  /** 償却資産申告の資産の種類 (§14.2): 1–6, empty = from the account. Changes at any time. */
  propertyTaxAssetType: optionalIntegerInRange("資産の種類", 1, 6).optional(),
  /** 申告の対象外の理由 (§14.1): empty = by the rules. Changes at any time. */
  propertyTaxExcludedReason: optionalText("申告の対象外の理由", 200).optional(),
});
export type FixedAssetUpdateInput = z.input<typeof fixedAssetUpdateSchema>;

/** 償却資産申告の申告先 (§14.4): 本店所在地の市町村; empty clears it. */
export const propertyTaxMunicipalitySchema = z.object({
  municipality: optionalText("申告先", 100),
});
export type PropertyTaxMunicipalityInput = z.input<typeof propertyTaxMunicipalitySchema>;

/** 登録の取消 (§5.2). */
export const fixedAssetVoidSchema = z.object({ reason: requiredText("理由", 500) });
export type FixedAssetVoidInput = z.input<typeof fixedAssetVoidSchema>;

/** 除却・売却 (§5.3): 売却額 0 or empty is a 除却; a sale needs the wallet paid into. */
export const fixedAssetDisposeSchema = z.object({
  date: requiredDate("日付"),
  proceeds: optionalPositiveYen("売却額"),
  walletId: optionalIdField("入金先の口座"),
  description: optionalText("摘要", 200),
});
export type FixedAssetDisposeInput = z.input<typeof fixedAssetDisposeSchema>;

/** `/closing?year=n`: 第 n 期, or `null` for the default year. */
export const closingQuerySchema = z.object({
  year: lenient<number | null>(z.coerce.number().int().min(1).max(100_000), null),
});
export type ClosingQuery = z.output<typeof closingQuerySchema>;

// ---------------------------------------------------------------------------
// 決算書の設定 (17-financial-statements §3.1, §11)
// ---------------------------------------------------------------------------

/**
 * A text of the statements (注記・事業報告): line breaks become `\n`, the ends are trimmed, and an
 * empty string is kept (a deliberate blank: the item is left out). `null` puts the 雛形 back. A
 * missing key leaves the stored text as it is.
 */
function statementText(label: string, max = STATEMENT_TEXT_MAX_LENGTH) {
  return z
    .preprocess(
      (value) => (typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : value),
      z
        .string({ error: `${label}の形式が正しくありません` })
        .max(max, { error: `${label}は ${max} 文字以内にしてください` })
        .nullable(),
    )
    .optional();
}

const issuedSharesField = fromText("発行済株式の総数", (text): Conversion<number | null> => {
  const normalized = toHalfWidthDigits(text).replace(/[,，]/g, "");
  if (normalized === "") return ok(null);
  if (!/^\d+$/.test(normalized)) {
    return problem("発行済株式の総数は株数の整数で入力してください");
  }
  const value = Number(normalized);
  if (!Number.isSafeInteger(value) || value < 1) {
    return problem("発行済株式の総数は 1 株以上の整数にしてください");
  }
  return ok(value);
});

const announcementUrlField = fromText("決算公告の URL", (text): Conversion<string | null> => {
  if (text === "") return ok(null);
  if (text.length > 500) return problem("決算公告の URL は 500 文字以内にしてください");
  if (!/^https?:\/\/[^\s]+$/.test(text)) {
    return problem("決算公告の URL は https:// から始まる形で入力してください");
  }
  return ok(text);
});

const simplifiedTaxClassField = fromText(
  "簡易課税の事業区分",
  (text): Conversion<SimplifiedTaxClass | null> => {
    if (text === "") return ok(null);
    const value = Number(toHalfWidthDigits(text));
    return (SIMPLIFIED_TAX_CLASSES as readonly number[]).includes(value)
      ? ok(value as SimplifiedTaxClass)
      : problem("簡易課税の事業区分は第 1 種〜第 6 種から選んでください");
  },
);

const otherNoteSchema = z
  .object({
    title: statementText("その他の注記の項目名", 100),
    body: statementText("その他の注記の内容"),
  })
  .transform((note) => ({ title: note.title ?? "", body: note.body ?? "" }))
  .superRefine((note, ctx) => {
    if (note.title === "" && note.body !== "") {
      ctx.addIssue({
        code: "custom",
        path: ["title"],
        message: "その他の注記の項目名を入力してください",
      });
    }
    if (note.title !== "" && note.body === "") {
      ctx.addIssue({
        code: "custom",
        path: ["body"],
        message: "その他の注記の内容を入力してください",
      });
    }
  });

/**
 * 決算書の設定 of one fiscal year (`FiscalYear.statementSettings`): the shape of
 * `StatementSettings` of `@niho-finance/reports`. Every key is optional: a missing key leaves the
 * stored value as it is (the form sends every key). その他の注記 left blank are dropped. The checks
 * against the fiscal year and between the dates are `saveStatementSettings`'s.
 */
export const statementSettingsSchema = z.object({
  issuedShares: issuedSharesField.optional(),
  shareholdersMeetingOn: optionalDate("株主総会の日").optional(),
  announcementPublishedOn: optionalDate("決算公告の掲載日").optional(),
  announcementUrl: announcementUrlField.optional(),
  notes: z
    .object({
      depreciation: statementText("固定資産の減価償却の方法"),
      revenueRecognition: statementText("収益及び費用の計上基準"),
      otherSignificant: statementText("その他の重要な事項"),
      accountingPolicyChanges: statementText("会計方針の変更"),
      presentationChanges: statementText("表示方法の変更"),
      errorCorrections: statementText("誤謬の訂正"),
      otherNotes: z
        .array(otherNoteSchema)
        .transform((notes) => notes.filter((note) => note.title !== "" || note.body !== ""))
        .pipe(
          z
            .array(z.object({ title: z.string(), body: z.string() }))
            .max(STATEMENT_OTHER_NOTES_MAX, {
              error: `その他の注記は ${STATEMENT_OTHER_NOTES_MAX} 項目までにしてください`,
            }),
        )
        .optional(),
    })
    .optional(),
  businessReport: z
    .object({
      progress: statementText("事業の経過及びその成果"),
      issues: statementText("対処すべき課題"),
      otherMatters: statementText("事業報告のその他の重要な事項"),
    })
    .optional(),
  simplifiedTaxClass: simplifiedTaxClassField.optional(),
});
export type StatementSettingsInput = z.input<typeof statementSettingsSchema>;
export type StatementSettingsPatch = z.output<typeof statementSettingsSchema>;

// ---------------------------------------------------------------------------
// 利用者 (23-users-and-expenses §1, §4)
// ---------------------------------------------------------------------------

/** The roles of 23 §1, strongest first (the order of the list and of the select). */
export const USER_ROLES = ["owner", "accountant", "viewer", "employee"] as const;

const EMAIL_MAX_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** How an email is compared and stored: without the surrounding spaces, in lower case. */
export function normalizeUserEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** メール: trimmed and lower-cased, then checked for the `name@example.com` shape. */
const userEmailField = fromText("メール", (text): Conversion<string> => {
  const email = normalizeUserEmail(text);
  if (email === "") return problem("メールを入力してください");
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email)) {
    return problem("メールの形式が正しくありません（例: name@example.com）");
  }
  return ok(email);
});

const userNameField = optionalText("名前", 40);

const userOrganizationFields = {
  employeeId: optionalIdField("従業員台帳"),
  defaultSegmentId: optionalIdField("既定のセグメント"),
  managerId: optionalIdField("承認者（上長）"),
};

/** 追加 (23 §4): the role defaults to 閲覧. */
export const userCreateSchema = z.object({
  email: userEmailField,
  name: userNameField,
  payrollAccess: z.boolean().default(false),
  role: enumWithDefault("役割", USER_ROLES, "viewer"),
  ...userOrganizationFields,
});
export type UserCreateInput = z.input<typeof userCreateSchema>;

/** 名前 / 役割 of a row (saved on blur or on change). Omitted keys are left as they are. */
export const userUpdateSchema = z.object({
  id: idField("利用者"),
  name: userNameField.optional(),
  payrollAccess: z.boolean().optional(),
  role: enumField("役割", USER_ROLES).optional(),
  ...z.object(userOrganizationFields).partial().shape,
});
export type UserUpdateInput = z.input<typeof userUpdateSchema>;

/** 無効にする / 有効にする. */
export const userActiveSchema = z.object({
  id: idField("利用者"),
  isActive: booleanField("状態"),
});
export type UserActiveInput = z.input<typeof userActiveSchema>;

// ---------------------------------------------------------------------------
// 立替精算 (23-users-and-expenses §5.2)
// ---------------------------------------------------------------------------

/** The largest amount of one claim (one receipt). */
export const EXPENSE_AMOUNT_MAX: Money = 999_999_999n;

/** Whole yen, 1 to 999,999,999. */
const expenseAmountField = fromText("金額", (text): Conversion<Money> => {
  if (text === "") return problem("金額を入力してください");
  const amount = parseYenInput(text);
  if (amount === null) return problem("金額は円の整数で入力してください");
  if (amount <= 0n) return problem("金額は 1 円以上にしてください");
  if (amount > EXPENSE_AMOUNT_MAX) return problem("金額は 999,999,999 円以下にしてください");
  return ok(amount);
});

/** 税区分: a purchase category or 対象外 (the sales side is never a claim's). */
const expenseTaxCategoryField = taxCategoryCodeField().superRefine((code, ctx) => {
  const direction = getTaxCategory(code)?.direction;
  if (direction !== "purchase" && direction !== "none") {
    ctx.addIssue({ code: "custom", message: "税区分は仕入の区分か対象外を選んでください" });
  }
});

/** 立替を出す (23 §5.2, §6). The amount is tax-inclusive; the account is checked by the ledger. */
export const expenseClaimSubmitSchema = z.object({
  externalNumber: optionalText("先方番号", 100).optional(),
  externalIssuer: optionalText("採番者", 200).optional(),
  duplicateReason: optionalText("別取引として記録する理由", 300).optional(),
  claimantId: idField("立替えた人"),
  spentOn: requiredDate("利用日"),
  amount: expenseAmountField,
  accountId: idField("科目"),
  taxCategoryCode: expenseTaxCategoryField,
  segmentId: optionalIdField("セグメント"),
  partnerId: optionalIdField("取引先"),
  description: requiredText("内容", 60),
  documentId: optionalIdField("証憑"),
});
export type ExpenseClaimSubmitInput = z.input<typeof expenseClaimSubmitSchema>;
export type ParsedExpenseClaimSubmit = z.output<typeof expenseClaimSubmitSchema>;

/** Claim ids (a row of checkboxes): an array, one id or nothing. Duplicates are dropped. */
const expenseClaimIdsField = z
  .preprocess(
    (value): unknown[] => {
      if (value === undefined || value === null || value === "") return [];
      if (!Array.isArray(value)) return [value];
      const list: unknown[] = value;
      return list;
    },
    z
      .array(z.string({ error: "立替精算が正しくありません" }).trim().min(1).max(64), {
        error: "立替精算が正しくありません",
      })
      .max(200, { error: "一度に支払えるのは 200 件までです" }),
  )
  .transform((ids) => [...new Set(ids)])
  .refine((ids) => ids.length > 0, { error: "支払う立替精算を選んでください" });

/**
 * 支払う (23 §5.2, §6): one claimant's claims in one entry. With a statement line
 * (`walletTransactionId`) the date is the line's.
 */
export const expensePaymentSchema = z.object({
  claimantId: idField("立替えた人"),
  claimIds: expenseClaimIdsField,
  paidOn: requiredDate("支払日"),
  walletId: idField("支払元の口座"),
  walletTransactionId: optionalIdField("明細"),
});
export type ExpensePaymentInput = z.input<typeof expensePaymentSchema>;
export type ParsedExpensePayment = z.output<typeof expensePaymentSchema>;

/** 支払の取消 / 取消 (23 §6): the reason is required. */
export const expenseReasonSchema = z.object({ reason: requiredText("理由", 500) });
export type ExpenseReasonInput = z.input<typeof expenseReasonSchema>;

/** A bank wallet whose bank API connection is read or changed (19-bank-api §6.3). */
export const bankWalletInputSchema = z.object({
  walletId: idField("口座"),
});
export type BankWalletInput = z.input<typeof bankWalletInputSchema>;

/** The bank's account ID: 12–29 letters and digits (GMO の `accountId`). */
const BANK_ACCOUNT_ID_PATTERN = /^[A-Za-z0-9]{12,29}$/;

/**
 * 口座の選択 (19-bank-api §1.1): the account ID is the radio's value. Whether the bank lists it for
 * the wallet's tokens is checked by `connectBankAccount`, not here.
 */
export const bankAccountChoiceSchema = z.object({
  walletId: idField("口座"),
  accountId: fromText("銀行の口座", (text) => {
    if (text === "") return problem("接続する口座を選んでください");
    if (!BANK_ACCOUNT_ID_PATTERN.test(text)) {
      return problem(
        "選んだ口座が正しくありません。画面を読み込み直して、口座を選び直してください",
      );
    }
    return ok(text);
  }),
});
export type BankAccountChoiceInput = z.input<typeof bankAccountChoiceSchema>;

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

// ---------------------------------------------------------------------------
// 賞与 (22-payroll §10)
// ---------------------------------------------------------------------------

/**
 * One person of a bonus run: what the screen lets change (master data comes from the database).
 * A bonus of 0 (or empty) means the person gets none in this run.
 */
export const payrollBonusItemSchema = z.object({
  employeeId: idField("従業員"),
  bonus: nonNegativeYen("賞与の額", { emptyAs: 0n }),
  /** 前月の給与（社会保険料等控除後）. Empty → 前月の給与なし. */
  previousMonthPay: optionalSignedYen("前月の給与（社会保険料等控除後）"),
  /** 前月の税額 (月額表). Empty → 0. */
  previousMonthTax: nonNegativeYen("前月の税額", { emptyAs: 0n }),
  /** 役員: 事前確定届出給与の届出の支給日 (§10.3). */
  filingDate: optionalDate("届け出た支給日"),
  /** 役員: 事前確定届出給与の届出の金額 (§10.3). */
  filingAmount: optionalPositiveYen("届け出た金額"),
});
export type PayrollBonusItemFormInput = z.input<typeof payrollBonusItemSchema>;

/** The table versions the preview used: the confirmation then computes with the same ones. */
export const payrollBonusTableIdsSchema = z.object({
  bonusWithholding: tableIdText,
  withholding: tableIdText,
  kenpo: tableIdText,
  pension: tableIdText,
  employment: tableIdText.nullable(),
});

/** 賞与の計算 → 確定 (22-payroll §10.5). */
export const payrollBonusRunSchema = z.object({
  payMonth: yearMonthField("支給月"),
  paymentDate: requiredDate("支払日"),
  title: requiredText("題名", 40),
  /** 賞与の計算期間が 6 か月を超える. */
  calcPeriodOver6Months: booleanField("計算期間"),
  /** Empty → 未払金〔給与〕. */
  payFromWalletId: optionalIdField("支払元"),
  withholdingSpecialDue: booleanField("源泉所得税の納期の特例"),
  items: z
    .array(payrollBonusItemSchema, { error: "従業員ごとの入力の形式が正しくありません" })
    .min(1, { error: "賞与を支給する従業員がいません。従業員を追加してください" })
    .max(100, { error: "従業員は 100 人までです" }),
  tableIds: payrollBonusTableIdsSchema.nullish().transform((value) => value ?? null),
  expected: payrollExpectedSchema.nullish().transform((value) => value ?? null),
});
export type PayrollBonusRunInput = z.input<typeof payrollBonusRunSchema>;
export type ParsedPayrollBonusRun = z.output<typeof payrollBonusRunSchema>;

// ---------------------------------------------------------------------------
// 年末調整 (22-payroll §11)
// ---------------------------------------------------------------------------

/** An amount of a declaration: whole yen, 0 or more; empty → 0. */
const yearEndAmount = (label: string) => nonNegativeYen(label, { emptyAs: 0n });

/** At most this many 扶養親族 / 特定親族 rows. */
export const YEAR_END_PEOPLE_MAX = 30;

/** A text of a 法定調書 field: trimmed, "" allowed, at most `max` characters. */
function slipText(label: string, max: number) {
  return fromText(label, (text): Conversion<string> => {
    if (text.length > max) return problem(`${label}は ${max} 文字以内にしてください`);
    return ok(text);
  });
}

/** フリガナ: カタカナ・ひらがな (全角・半角), spaces, ー and ・ only. */
function furiganaField(label: string, max = 60) {
  return fromText(label, (text): Conversion<string> => {
    if (text.length > max) return problem(`${label}は ${max} 文字以内にしてください`);
    if (
      !/^[\u3041-\u3096\u309b\u309c\u30a1-\u30fa\u30fc\u30fb\uff65-\uff9f\s\u3000]*$/.test(text)
    ) {
      return problem(`${label}はカタカナかひらがなで入れてください`);
    }
    return ok(text);
  });
}

/**
 * A relative's name on 法定調書 (22-payroll §12.2): DB only, never a マイナンバー. Optional on every
 * person of the declaration so that declarations saved before §12 still read.
 */
export const yearEndPersonSchema = z.object({
  name: slipText("氏名", 30),
  furigana: furiganaField("フリガナ"),
  nonResident: booleanField("非居住者"),
});

/** The recipient's fields of 給与支払報告書 (§12.2). */
export const yearEndRecipientSchema = z.object({
  furigana: furiganaField("受給者のフリガナ"),
  address: slipText("住所", 60),
  municipalityCode: fromText("提出先市町村コード", (text): Conversion<string> => {
    const digits = toHalfWidthDigits(text);
    if (digits !== "" && !/^\d{6}$/.test(digits)) {
      return problem("提出先市町村コードは 6 桁の数字（全国地方公共団体コード）にしてください");
    }
    return ok(digits);
  }),
  recipientNo: fromText("受給者番号", (text): Conversion<string> => {
    const value = toHalfWidthDigits(text);
    if (value.length > 25) return problem("受給者番号は 25 文字以内にしてください");
    if (!/^[0-9A-Za-z-]*$/.test(value)) {
      return problem("受給者番号は半角の英数字とハイフンにしてください");
    }
    return ok(value);
  }),
});

/** 前職の支払者 (源泉徴収票の摘要・統一 CSV の他の支払者). */
export const yearEndPreviousPayerSchema = z.object({
  name: slipText("前職の支払者の名称", 30),
  address: slipText("前職の支払者の住所", 60),
  leftOn: optionalDate("前職の退職日"),
});

const yearEndDependentSchema = z
  .object({
    person: yearEndPersonSchema.optional(),
    category: enumField("扶養親族の区分", DEPENDENT_CATEGORIES),
    disability: enumField("障害の区分", DISABILITY_KINDS),
    /** 一般の扶養親族だけ: 16〜18 歳 (23 歳未満). */
    under23: booleanField("23 歳未満"),
  })
  .transform((value) => ({
    ...value,
    under23: value.category === "general" ? value.under23 : false,
  }));

const yearEndSpouseSchema = z.object({
  totalIncome: yearEndAmount("配偶者の合計所得の見積額"),
  elderly: booleanField("老人控除対象配偶者"),
  disability: enumField("配偶者の障害の区分", DISABILITY_KINDS),
  person: yearEndPersonSchema.optional(),
});

const yearEndInsuranceSchema = z.object({
  newGeneral: yearEndAmount("一般の生命保険料（新）"),
  oldGeneral: yearEndAmount("一般の生命保険料（旧）"),
  medical: yearEndAmount("介護医療保険料"),
  newPension: yearEndAmount("個人年金保険料（新）"),
  oldPension: yearEndAmount("個人年金保険料（旧）"),
  under23Dependent: booleanField("23 歳未満の扶養親族"),
  earthquake: yearEndAmount("地震保険料"),
  oldLongTerm: yearEndAmount("旧長期損害保険料"),
  socialInsurance: yearEndAmount("申告による社会保険料"),
  smallBusinessMutualAid: yearEndAmount("小規模企業共済等掛金"),
});

const yearEndPreviousEmployerSchema = z.object({
  paid: yearEndAmount("前職の支払金額"),
  socialInsurance: yearEndAmount("前職の社会保険料"),
  withheld: yearEndAmount("前職の源泉徴収税額"),
  payer: yearEndPreviousPayerSchema.optional(),
});

/**
 * 年末調整の申告 (22-payroll §11.4): categories, counts and income estimates, and (§12.2, optional)
 * the names, フリガナ and addresses of 法定調書 — never a マイナンバー. Validates both the form's values
 * and the stored JSON (`PayrollYearEndDeclaration.declarations`, amounts as decimal strings); the
 * output is `YearEndDeclaration` of the payroll core.
 */
export const yearEndDeclarationSchema = z.object({
  dependents: z
    .array(yearEndDependentSchema, { error: "扶養親族の形式が正しくありません" })
    .max(YEAR_END_PEOPLE_MAX, { error: `扶養親族は ${YEAR_END_PEOPLE_MAX} 人までです` }),
  self: z.object({
    disability: enumField("本人の障害", SELF_DISABILITY_KINDS),
    widowStatus: enumField("寡婦・ひとり親", WIDOW_STATUSES),
    workingStudent: booleanField("勤労学生"),
  }),
  otherIncome: yearEndAmount("給与以外の所得の見積額"),
  spouse: yearEndSpouseSchema.nullish().transform((value) => value ?? null),
  specificRelatives: z
    .array(
      z.object({
        totalIncome: yearEndAmount("特定親族の合計所得の見積額"),
        person: yearEndPersonSchema.optional(),
      }),
      { error: "特定親族の形式が正しくありません" },
    )
    .max(YEAR_END_PEOPLE_MAX, { error: `特定親族は ${YEAR_END_PEOPLE_MAX} 人までです` }),
  incomeAdjustment: booleanField("所得金額調整控除の要件"),
  insurance: yearEndInsuranceSchema,
  housingLoanCredit: yearEndAmount("住宅借入金等特別控除額"),
  previousEmployer: yearEndPreviousEmployerSchema.nullish().transform((value) => value ?? null),
  recipient: yearEndRecipientSchema.optional(),
});
export type YearEndDeclarationFormInput = z.input<typeof yearEndDeclarationSchema>;

/**
 * 法定調書の欄を保存 (22-payroll §12.2): the recipient's fields and the names of the saved
 * declaration's people (by their order there), and 前職の支払者. Saved even after 年末調整 is
 * confirmed (nothing of the calculation changes).
 */
export const yearEndStatementSaveSchema = z.object({
  year: integerInRange("年分", 2000, 2100),
  employeeId: idField("従業員"),
  recipient: yearEndRecipientSchema,
  spouse: yearEndPersonSchema.nullish().transform((value) => value ?? null),
  dependents: z
    .array(yearEndPersonSchema, { error: "扶養親族の形式が正しくありません" })
    .max(YEAR_END_PEOPLE_MAX),
  specificRelatives: z
    .array(yearEndPersonSchema, { error: "特定親族の形式が正しくありません" })
    .max(YEAR_END_PEOPLE_MAX),
  previousPayer: yearEndPreviousPayerSchema.nullish().transform((value) => value ?? null),
});
export type YearEndStatementSaveInput = z.input<typeof yearEndStatementSaveSchema>;

/** 個人 / 法人 / 未確認 of a partner (報酬の支払調書, §12.2). */
export const PARTNER_INDIVIDUAL_CHOICES = ["individual", "corporation", "unknown"] as const;

export const partnerIndividualSchema = z
  .object({
    id: idField("取引先"),
    choice: enumField("個人か法人か", PARTNER_INDIVIDUAL_CHOICES),
  })
  .transform((value) => ({
    id: value.id,
    isIndividual:
      value.choice === "individual" ? true : value.choice === "corporation" ? false : null,
  }));
export type PartnerIndividualInput = z.input<typeof partnerIndividualSchema>;

/** 申告を保存 (§11.5). */
export const yearEndDeclarationSaveSchema = z.object({
  year: integerInRange("年分", 2000, 2100),
  employeeId: idField("従業員"),
  declaration: yearEndDeclarationSchema,
});
export type YearEndDeclarationSaveInput = z.input<typeof yearEndDeclarationSaveSchema>;

/** The year and the person of 年末調整を確定, with what the confirmation dialog showed. */
export const yearEndConfirmSchema = z.object({
  year: integerInRange("年分", 2000, 2100),
  employeeId: idField("従業員"),
  settlementLabel: z.string().max(60).optional(),
  /** 年調年税額 and 過不足 shown: the confirmation is refused when they changed meanwhile. */
  expected: z
    .object({
      annualTax: signedYenOrZero("年調年税額"),
      difference: signedYenOrZero("過不足"),
    })
    .nullish()
    .transform((value) => value ?? null),
});
export type YearEndConfirmInput = z.input<typeof yearEndConfirmSchema>;

/** The inputs kept in `PayrollYearEnd.snapshot.input` (amounts as decimal strings). */
export const yearEndSnapshotInputSchema = z.object({
  year: integerInRange("年分", 2000, 2100),
  taxColumn: enumField("源泉徴収の区分", EMPLOYEE_TAX_COLUMNS),
  salary: z.object({
    pay: yearEndAmount("給与の課税支給額"),
    bonus: yearEndAmount("賞与の額"),
    socialInsurance: yearEndAmount("社会保険料"),
    withheld: yearEndAmount("源泉所得税"),
  }),
  declaration: yearEndDeclarationSchema,
});
