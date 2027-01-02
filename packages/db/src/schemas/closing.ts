import {
  DEFERRED_AMORTIZATION_MODES,
  parseYenInput,
  ACCRUAL_TYPES,
  type Money,
} from "@niho-finance/ledger";
import {
  SIMPLIFIED_TAX_CLASSES,
  STATEMENT_OTHER_NOTES_MAX,
  STATEMENT_TEXT_MAX_LENGTH,
  type SimplifiedTaxClass,
} from "@niho-finance/reports";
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
  booleanField,
  enumField,
  type Conversion,
  fromText,
  ok,
  problem,
  toHalfWidthDigits,
  nonNegativeYen,
} from "../schema-fields";
import { lenient } from "../audit-filter";
import { taxCategoryCodeField, optionalPositiveYen } from "./fields";
import { counterpartField } from "./entries";
import { carriedAssetFields, fixedAssetFields } from "./assets";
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
