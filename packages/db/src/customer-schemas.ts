// Requires features: customers
import { z } from "zod";
import { todayInJapan } from "./dates";
import {
  enumField,
  idField,
  nonNegativeYen,
  optionalDate,
  optionalIdField,
  optionalText,
  requiredDate,
  requiredText,
} from "./schema-fields";
import { userEmailField } from "./user-schemas";

export const CUSTOMER_KIND_LABELS = { company: "会社", person: "個人" };
export const CUSTOMER_RECORD_KIND_LABELS = {
  phone: "電話",
  message: "メール・チャット",
  visit: "訪問",
  meeting: "来社・面談",
  memo: "メモ",
};
export const DEAL_STAGE_KIND_LABELS = { open: "進行中", hold: "保留", won: "受注", lost: "失注" };
export const DEAL_LOSS_REASON_LABELS = {
  price: "価格",
  competitor: "他社に決定",
  timing: "時期が合わない",
  unreachable: "連絡が取れない",
  other: "その他",
};
export const INITIAL_DEAL_STAGES = [
  { name: "問い合わせ", kind: "open" },
  { name: "面談", kind: "open" },
  { name: "見積提出", kind: "open" },
  { name: "受注", kind: "won" },
  { name: "失注", kind: "lost" },
  { name: "保留", kind: "hold" },
] as const;

/** Japanese keyboards enter these for the hyphen of a phone number. */
const HYPHENS = /[\u2010-\u2015\u2212ー]/gu;
export function isPhoneLike(value: string) {
  const text = value.normalize("NFKC").replace(HYPHENS, "-");
  return /^[\d+()\s-]+$/u.test(text) && /\d/u.test(text);
}

export function normalizeCustomerText(value: string, phone = false) {
  const text = value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, "")
    .replace(/[ぁ-ゖゝゞ]/gu, (kana) => String.fromCharCode(kana.charCodeAt(0) + 0x60));
  return phone ? text.replace(/\D/gu, "") : text;
}

export const customerMemoLimit = 2000;
export const customerRecordLimit = 5000;
const phone = (label: string) =>
  optionalText(label, 30).refine((text) => !text || isPhoneLike(text), {
    message: label + "は数字と + - ( ) 空白で入力してください",
  });
const contact = {
  name: requiredText("名前", 100),
  nameKana: optionalText("ふりがな", 100),
  phone: phone("電話"),
  mobile: phone("携帯"),
  email: z
    .preprocess(
      (value) => (typeof value === "string" && !value.trim() ? null : value),
      userEmailField.nullish(),
    )
    .transform((value) => value ?? null),
};
export const customerContactSchema = z.object({ ...contact, role: optionalText("役割", 100) });
export const customerSchema = z.object({
  ...contact,
  kind: enumField("区分", ["company", "person"]),
  address: optionalText("住所", 300),
  source: optionalText("きっかけ", 50),
  memo: optionalText("メモ", customerMemoLimit),
  assigneeId: optionalIdField("担当"),
});
export const customerRecordSchema = z.object({
  kind: z
    .enum(["phone", "message", "visit", "meeting", "memo"], { error: "種別を選んでください" })
    .default("phone"),
  occurredAt: z
    .date({ error: "日時を確認してください" })
    .default(() => new Date())
    .refine((date) => date.getTime() <= Date.now() + 60_000, {
      message: "対応の日時は現在以前にしてください",
    }),
  content: requiredText("内容", customerRecordLimit),
  dealId: optionalIdField("案件"),
  contactId: optionalIdField("連絡先"),
});
export const customerTaskSchema = z.object({
  content: z.preprocess(
    (value) =>
      value === undefined || (typeof value === "string" && !value.trim()) ? "連絡" : value,
    requiredText("予定の内容", 100),
  ),
  dueOn: requiredDate("期日"),
  assigneeId: idField("担当"),
  dealId: optionalIdField("案件"),
});
export const dealSchema = z.object({
  title: requiredText("件名", 100),
  amount: nonNegativeYen("見込み金額", { emptyAs: null }).refine(
    (value) => value === null || value <= 999999999999n,
    { message: "見込み金額は999,999,999,999円以下にしてください" },
  ),
  expectedOn: optionalDate("受注予定日"),
  assigneeId: optionalIdField("担当"),
  memo: optionalText("メモ", 2000),
});
export const createDealSchema = dealSchema.extend({ stageId: optionalIdField("フェーズ") });
export const dealStageName = requiredText("フェーズの名前", 20);
export const dealStageChangeSchema = z.object({
  stageId: idField("フェーズ"),
  closedOn: optionalDate("決まった日").refine((date) => !date || date <= todayInJapan(), {
    message: "決まった日は今日以前にしてください",
  }),
  lossReason: z
    .enum(["price", "competitor", "timing", "unreachable", "other"], {
      error: "失注の理由を確認してください",
    })
    .nullish(),
  lossNote: optionalText("失注の補足", 500),
});
export const customerRevision = z.object({
  id: idField("対象"),
  expectedRevision: z.int().positive({ error: "画面を読み込み直してください" }),
});
export const saveCustomerRecordSchema = customerRecordSchema.extend({
  customerId: idField("顧客"),
  recordedById: idField("記入者").optional(),
  nextTask: customerTaskSchema.optional(),
  stageChange: dealStageChangeSchema
    .extend({ expectedRevision: customerRevision.shape.expectedRevision })
    .optional(),
  completeTask: customerRevision.optional(),
});
export const createCustomerSchema = customerSchema.extend({
  firstRecord: customerRecordSchema.optional(),
});
