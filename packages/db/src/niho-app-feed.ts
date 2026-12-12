import { DOCUMENT_KINDS, DOCUMENT_MAX_BYTES } from "@niho-finance/ledger";
import { z } from "zod";

export const NIHO_APP_IMPORTER = "niho_app";

export const nihoAppIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
const timestamp = z.iso.datetime();
const text = (max: number) => z.string().trim().min(1).max(max);
const classification = {
  categoryKey: nihoAppIdSchema.nullable().default(null),
  categoryName: text(100).nullable().default(null),
  taxCategoryCode: text(100).nullable().default(null),
};
export const nihoAppCursorSchema = z.object({ changedAt: timestamp, changeId: nihoAppIdSchema });
export type NihoAppCursor = z.infer<typeof nihoAppCursorSchema>;

const evidenceSchema = z.object({
  id: nihoAppIdSchema,
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/i)
    .transform((hash) => hash.toLowerCase()),
  byteSize: z.number().int().min(1).max(DOCUMENT_MAX_BYTES),
  mime: text(127),
  kind: z.enum(DOCUMENT_KINDS),
  receivedOn: z.iso.date().nullable().default(null),
  receiptMethod: z.enum(["paper", "electronic"]).nullable().default(null),
});
export type NihoAppEvidence = z.infer<typeof evidenceSchema>;

const revision = {
  recordId: nihoAppIdSchema,
  version: z.number().int().min(1).max(2_147_483_647),
  cursor: nihoAppCursorSchema,
};
const movement = z
  .object({
    ...revision,
    ...classification,
    kind: z.literal("movement"),
    type: z.enum(["sale", "refund", "income", "expense"]),
    method: z.enum(["cash", "paypay", "bank_transfer", "other"]),
    occurredAt: timestamp,
    amountYen: z.number().int().positive(),
    description: text(500).nullable().default(null),
    counterparty: text(200).nullable().default(null),
    taxAmountYen: z.number().int().nonnegative().nullable().default(null),
    invoiceRegistrationNumber: z
      .string()
      .regex(/^T\d{13}$/)
      .nullable()
      .default(null),
    evidence: z.array(evidenceSchema).max(20).default([]),
  })
  .refine((item) => item.taxAmountYen === null || item.taxAmountYen <= item.amountYen)
  .transform((item) => (item.type === "expense" ? item : { ...item, counterparty: null }));

const stripe = z
  .object({
    ...revision,
    ...classification,
    kind: z.literal("stripe"),
    chargeId: z
      .string()
      .regex(/^ch_[A-Za-z0-9]+$/)
      .max(128)
      .nullable()
      .default(null),
    paymentIntentId: z
      .string()
      .regex(/^pi_[A-Za-z0-9]+$/)
      .max(128)
      .nullable()
      .default(null),
    refundId: z
      .string()
      .regex(/^re_[A-Za-z0-9]+$/)
      .max(128)
      .nullable()
      .default(null),
  })
  .refine(
    (item) => item.chargeId !== null || item.paymentIntentId !== null || item.refundId !== null,
  );

export const nihoAppRevisionSchema = z.union([
  movement,
  stripe,
  z.object({ ...revision, kind: z.literal("cancelled") }),
]);
export type NihoAppRevision = z.infer<typeof nihoAppRevisionSchema>;
export type NihoAppMovement = Extract<NihoAppRevision, { kind: "movement" }>;
export type NihoAppStripeRevision = Extract<NihoAppRevision, { kind: "stripe" }>;

export const NIHO_APP_PAGE_SIZE = 50;
export const nihoAppPageSchema = z.object({
  records: z.array(nihoAppRevisionSchema).max(NIHO_APP_PAGE_SIZE),
  hasMore: z.boolean(),
});

export interface NihoAppFeed {
  readPage: (request: {
    spotId: string;
    changedSince: string | null;
    after: NihoAppCursor | null;
  }) => Promise<z.infer<typeof nihoAppPageSchema>>;
}

function orderedTimestamp(text: string): string {
  const [date = "", fraction = ""] = text.slice(0, -1).split(".");
  return date + "." + fraction.padEnd(9, "0");
}

export function compareNihoAppCursors(a: NihoAppCursor, b: NihoAppCursor): number {
  const left = orderedTimestamp(a.changedAt);
  const right = orderedTimestamp(b.changedAt);
  if (left !== right) return left < right ? -1 : 1;
  return a.changeId < b.changeId ? -1 : Number(a.changeId > b.changeId);
}

export function nihoAppStripeIds(item: NihoAppStripeRevision): string[] {
  if (item.refundId) return [item.refundId];
  return [item.chargeId, item.paymentIntentId].filter((id): id is string => id !== null);
}

export function nihoAppSignedYen(item: NihoAppMovement): bigint {
  const amount = BigInt(item.amountYen);
  return item.type === "expense" || item.type === "refund" ? -amount : amount;
}

export function nihoAppDescription(item: NihoAppMovement): string {
  const defaults = { sale: "売上", refund: "返金", income: "収入", expense: "支出" };
  return item.description ?? item.categoryName ?? defaults[item.type];
}
