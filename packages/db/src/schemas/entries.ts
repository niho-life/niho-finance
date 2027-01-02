import {
  parseYenInput,
  SIDES,
  type CalendarDate,
  type EntryCounterpart,
} from "@niho-finance/ledger";
import { z } from "zod";

import {
  requiredText,
  optionalText,
  requiredDate,
  optionalDate,
  positiveYen,
  idField,
  optionalIdField,
  enumField,
  type Conversion,
  fromText,
  ok,
  orNull,
  problem,
} from "../schema-fields";
import { lenient, filterDate, filterId, filterPage } from "../audit-filter";
import { taxCategoryCodeField, optionalPositiveYen, signedYen } from "./fields";
import { expenseScheduleSchema } from "./schedules";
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

/** 入金先 / 支払元: `wallet:<id>` or `account:<id>` (one select with two optgroups, 11 §4.1). */
function parseCounterpart(text: string, label: string): Conversion<EntryCounterpart> {
  const match = /^(wallet|account):(\S{1,64})$/.exec(text);
  const id = match?.[2];
  if (!match || !id) return problem(`${label}が正しくありません`);
  return ok(
    match[1] === "wallet" ? { kind: "wallet", walletId: id } : { kind: "account", accountId: id },
  );
}

export function counterpartField(label: string) {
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
/**
 * 状態 of the journal list: 登録済み (default: the entries in force, reversals left out) /
 * 取消済み (the voided entries and their reversals) / すべて.
 */
export const ENTRY_STATUS_FILTERS = ["posted", "voided", "all"] as const;
export type EntryStatusFilter = (typeof ENTRY_STATUS_FILTERS)[number];

const filterYen = lenient(
  z.string().transform((text) => parseYenInput(text)),
  null,
);

/** Transaction list URL (11 §3). */
export const entriesFilterSchema = z.object({
  from: filterDate,
  to: filterDate,
  account: filterId,
  partner: filterId,
  segment: filterId,
  tag: filterId,
  status: lenient<EntryStatusFilter>(z.enum(ENTRY_STATUS_FILTERS), "posted"),
  minimum: filterYen,
  maximum: filterYen,
  evidence: lenient<"present" | "missing" | null>(z.enum(["present", "missing"]), null),
  /** 摘要 and the lines' 摘要, partial match. */
  q: lenient<string | null>(z.string().trim().min(1).max(100), null),
  page: filterPage,
});
export type EntriesFilter = z.output<typeof entriesFilterSchema>;
