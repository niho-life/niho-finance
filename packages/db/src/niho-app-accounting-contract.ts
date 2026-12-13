import { z } from "zod";

const id = z.string().min(1).max(200);
const dateTime = z.iso.datetime({ offset: true });
const cursorValue = z.string().min(1).max(4096);
const taxTreatment = z.enum(["STANDARD", "REDUCED", "EXEMPT", "OUT_OF_SCOPE"]);

const evidenceSchema = z.object({
  id,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  receiptForm: z.enum(["PAPER", "ELECTRONIC"]),
  documentType: z.enum(["RECEIPT", "INVOICE", "DELIVERY_NOTE", "OTHER"]),
  receivedOn: z.iso.date(),
  sizeBytes: z
    .int()
    .positive()
    .max(10 * 1024 * 1024),
  contentType: z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp"]),
});

const revisionFields = {
  id,
  number: z.int().positive(),
  recordedAt: dateTime,
};
const flowKind = z.enum(["BILLING_SALE", "BILLING_REFUND"]);
const saleTax = z.object({ treatment: taxTreatment, ratePercent: z.int().min(0).max(100) });
const stripeReference = z
  .object({
    paymentIntentId: z
      .string()
      .regex(/^pi_[A-Za-z0-9]+$/)
      .nullable(),
    chargeId: z
      .string()
      .regex(/^ch_[A-Za-z0-9]+$/)
      .nullable(),
    refundId: z
      .string()
      .regex(/^re_[A-Za-z0-9]+$/)
      .nullable(),
    invoiceId: z
      .string()
      .regex(/^in_[A-Za-z0-9]+$/)
      .nullish(),
  })
  .refine((ref) => Object.values(ref).some(Boolean));

export const nihoAppAccountingPageSchema = z
  .object({
    items: z
      .array(
        z.union([
          z.object({
            ...revisionFields,
            kind: flowKind.optional(),
            status: z.enum(["CANCELED", "OUT_OF_SCOPE"]),
          }),
          z.object({
            ...revisionFields,
            kind: z.never().optional(),
            status: z.literal("UPSERT"),
            type: z.enum(["OTHER_INCOME", "EXPENSE"]),
            occurredAt: dateTime,
            categoryKey: id,
            categoryName: z.string(),
            amountYen: z.int().positive(),
            currency: z.literal("JPY"),
            paymentMethod: z.enum(["CASH", "PAYPAY", "CARD", "BANK_TRANSFER", "OTHER"]),
            counterpartyName: z.string().nullable(),
            description: z.string().nullable(),
            taxTreatment: z.string().nullable(),
            taxAmountYen: z.int().nonnegative().nullable(),
            qualifiedInvoiceNumber: z.string().nullable(),
            evidence: z.array(evidenceSchema),
          }),
          z
            .object({
              ...revisionFields,
              kind: flowKind,
              status: z.literal("UPSERT"),
              occurredAt: dateTime,
              correctsEntryId: id.nullable(),
              categoryKey: id.nullable(),
              categoryName: z.string().nullable(),
              amountYen: z.int().nullable(),
              currency: z.literal("JPY"),
              paymentMethod: z.string().nullable(),
              tax: saleTax.nullable(),
              stripe: stripeReference.nullable(),
            })
            .refine((item) =>
              item.stripe
                ? item.amountYen === null
                : item.amountYen !== null &&
                  (item.kind === "BILLING_SALE" ? item.amountYen > 0 : item.amountYen < 0),
            ),
        ]),
      )
      .max(100),
    nextCursor: cursorValue.nullable(),
    checkpoint: cursorValue.nullable(),
  })
  .refine(({ nextCursor, checkpoint }) => Boolean(nextCursor) !== Boolean(checkpoint));

export type NihoAppAccountingPage = z.infer<typeof nihoAppAccountingPageSchema>;
export type NihoAppAccountingItem = NihoAppAccountingPage["items"][number];
export type NihoAppAccountingEvidence = z.infer<typeof evidenceSchema>;
