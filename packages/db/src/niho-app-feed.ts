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
export const nihoAppCursorSchema = z.string().min(1).max(4096);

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
};
export const NIHO_APP_BOOKING_PROVIDERS = ["spacemarket", "instabase"] as const;
export const nihoAppBookingSchema = z.object({
  provider: z.enum(NIHO_APP_BOOKING_PROVIDERS),
  usageMonth: z.iso.date().refine((day) => day.endsWith("-01")),
  status: z.enum(["provisional", "final"]),
});

const movement = z
  .object({
    ...revision,
    ...classification,
    kind: z.literal("movement"),
    type: z.enum(["sale", "refund", "income", "expense"]),
    method: z.enum(["cash", "paypay", "bank_transfer", "other"]),
    booking: nihoAppBookingSchema.optional(),
    correctsRecordId: nihoAppIdSchema.nullable().optional(),
    occurredAt: timestamp,
    amountYen: z.number().int().positive(),
    description: text(2000).nullable().default(null),
    counterparty: text(200).nullable().default(null),
    taxAmountYen: z.number().int().nonnegative().nullable().default(null),
    invoiceRegistrationNumber: z
      .string()
      .regex(/^T\d{13}$/)
      .nullable()
      .default(null),
    evidence: z.array(evidenceSchema).default([]),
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
    invoiceId: z
      .string()
      .regex(/^in_[A-Za-z0-9]+$/)
      .max(128)
      .nullable()
      .default(null),
  })
  .refine(
    (item) =>
      item.chargeId !== null ||
      item.paymentIntentId !== null ||
      item.refundId !== null ||
      item.invoiceId !== null,
  );

export const nihoAppRevisionSchema = z.union([
  movement,
  stripe,
  z.object({ ...revision, kind: z.literal("cancelled") }),
]);
export type NihoAppRevision = z.infer<typeof nihoAppRevisionSchema>;
export type NihoAppMovement = Extract<NihoAppRevision, { kind: "movement" }>;
export type NihoAppStripeRevision = Extract<NihoAppRevision, { kind: "stripe" }>;

export function isNihoAppMatchMovement(item: NihoAppRevision): item is NihoAppMovement {
  return (
    item.kind === "movement" &&
    (item.method === "bank_transfer" ||
      (item.method === "other" && (item.type === "income" || item.type === "expense")))
  );
}

export const NIHO_APP_PAGE_SIZE = 50;
export const nihoAppPageSchema = z
  .object({
    records: z.array(nihoAppRevisionSchema).max(NIHO_APP_PAGE_SIZE),
    nextCursor: nihoAppCursorSchema.nullable(),
    checkpoint: nihoAppCursorSchema.nullable(),
  })
  .refine(({ nextCursor, checkpoint }) => (nextCursor === null) !== (checkpoint === null));

export interface NihoAppFeed {
  readPage: (request: {
    spotId: string;
    cursor: string | null;
  }) => Promise<z.infer<typeof nihoAppPageSchema>>;
}

export function nihoAppStripeIds(item: NihoAppStripeRevision): string[] {
  if (item.refundId) return [item.refundId];
  return [item.chargeId, item.paymentIntentId, item.invoiceId].filter(
    (id): id is string => id !== null,
  );
}

export function nihoAppSignedYen(item: NihoAppMovement): bigint {
  const amount = BigInt(item.amountYen);
  return item.type === "expense" || item.type === "refund" ? -amount : amount;
}

export function nihoAppDescription(item: NihoAppMovement): string {
  const defaults = { sale: "売上", refund: "返金", income: "収入", expense: "支出" };
  return item.description ?? item.categoryName ?? defaults[item.type];
}
