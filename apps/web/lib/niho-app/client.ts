import {
  NihoAppSyncError,
  nihoAppIdSchema,
  nihoAppCursorSchema,
  nihoAppPageSchema,
  NIHO_APP_PAGE_SIZE,
  todayInJapan,
  type NihoAppFeed,
  type NihoAppRevision,
} from "@niho-finance/db";
import { FOOD_RATE_PERIOD } from "@niho-finance/ledger";
import { z } from "zod";
import { Compute } from "google-auth-library";

interface ClientConfig {
  apiOrigin?: string;
  audience?: string;
}

interface ClientOptions {
  fetch?: typeof fetch;
  idToken?: (audience: string) => Promise<string>;
}

const identity = { id: nihoAppIdSchema, number: z.number().int().positive() };
const billingKind = z.enum(["BILLING_SALE", "BILLING_REFUND"]);
const paymentMethodSchema = z.enum(["CASH", "PAYPAY", "CARD", "BANK_TRANSFER", "OTHER"]);
const originalSchema = z.object({
  id: nihoAppIdSchema,
  sha256: z.string(),
  receiptForm: z.enum(["PAPER", "ELECTRONIC"]),
  documentType: z.enum(["RECEIPT", "INVOICE", "DELIVERY_NOTE", "OTHER"]),
  receivedOn: z.iso.date(),
  sizeBytes: z.number().int().positive(),
  contentType: z.string(),
});
const movementSchema = z.object({
  ...identity,
  status: z.literal("UPSERT"),
  type: z.enum(["OTHER_INCOME", "EXPENSE"]),
  occurredAt: z.iso.datetime(),
  categoryKey: z.string(),
  categoryName: z.string(),
  amountYen: z.number().int().positive(),
  currency: z.literal("JPY"),
  paymentMethod: paymentMethodSchema,
  counterpartyName: z.string().nullable(),
  description: z.string().nullable(),
  taxTreatment: z.string().nullable(),
  taxAmountYen: z.number().int().nonnegative().nullable(),
  qualifiedInvoiceNumber: z.string().nullable(),
  evidence: z.array(originalSchema),
});
const billingMovementSchema = z
  .object({
    ...identity,
    kind: billingKind,
    status: z.literal("UPSERT"),
    occurredAt: z.iso.datetime(),
    categoryKey: z.string().nullable(),
    categoryName: z.string().nullable(),
    correctsEntryId: nihoAppIdSchema.nullable().optional(),
    externalBooking: z
      .object({
        providerKind: z.enum(["SPACEMARKET", "INSTABASE", "CUSTOM"]),
        usageMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        status: z.enum(["PROVISIONAL", "CONFIRMED"]),
      })
      .optional(),
    currency: z.literal("JPY"),
    tax: z
      .object({
        treatment: z.string(),
        ratePercent: z.number().int(),
      })
      .nullable(),
  })
  .and(
    z.union([
      z.object({
        paymentMethod: paymentMethodSchema,
        amountYen: z.number().int().refine(Number.isSafeInteger),
        stripe: z.null(),
      }),
      z.object({
        paymentMethod: z.literal("STRIPE"),
        amountYen: z.null(),
        stripe: z.object({
          chargeId: z.string().nullable(),
          paymentIntentId: z.string().nullable(),
          refundId: z.string().nullable(),
          invoiceId: z.string().nullable(),
        }),
      }),
    ]),
  )
  .refine((item) => {
    if (item.kind === "BILLING_REFUND") {
      return item.stripe ? item.stripe.refundId !== null : item.amountYen < 0;
    }
    return item.stripe ? item.stripe.refundId === null : item.amountYen > 0;
  });
const pageSchema = z.object({
  items: z
    .array(
      z.union([
        movementSchema,
        billingMovementSchema,
        z.object({
          ...identity,
          status: z.enum(["CANCELED", "OUT_OF_SCOPE"]),
        }),
      ]),
    )
    .max(NIHO_APP_PAGE_SIZE),
  nextCursor: nihoAppCursorSchema.nullable(),
  checkpoint: nihoAppCursorSchema.nullable(),
});

type Movement = z.infer<typeof movementSchema>;

const paymentMethods = {
  CASH: "cash",
  PAYPAY: "paypay",
  BANK_TRANSFER: "bank_transfer",
  CARD: "other",
  OTHER: "other",
} as const;

/**
 * 軽減 as a rate. From 2027-04-01 food at 1% stands beside 8%, and the record has the treatment
 * only: its tax tells them apart. `null` when it does not.
 */
function reducedRate(item: Movement): "8r" | "1r" | null {
  if (todayInJapan(new Date(item.occurredAt)) < FOOD_RATE_PERIOD.from) return "8r";
  const tax = item.taxAmountYen;
  if (tax === null) return null;
  // Within a yen of the rate's tax, however it was rounded.
  const fits = (rate: number) => Math.abs(tax * (100 + rate) - item.amountYen * rate) <= 100 + rate;
  return fits(8) === fits(1) ? null : fits(8) ? "8r" : "1r";
}

function taxCategory(item: Movement) {
  const side = item.type === "EXPENSE" ? "purchase" : "sales";
  switch (item.taxTreatment) {
    case "OUT_OF_SCOPE":
      return `${side}_out`;
    case "EXEMPT":
      return `${side}_exempt`;
    // The upstream rate alone cannot establish the category for deductible purchases.
    case "STANDARD":
      return side === "sales" || item.qualifiedInvoiceNumber ? `${side}_10` : null;
    case "REDUCED": {
      const rate = reducedRate(item);
      return rate && (side === "sales" || item.qualifiedInvoiceNumber) ? `${side}_${rate}` : null;
    }
    case null:
    default:
      return null;
  }
}

function billingTaxCategory(tax: z.infer<typeof billingMovementSchema>["tax"]) {
  if (tax?.treatment === "STANDARD" && tax.ratePercent === 10) return "sales_10";
  if (tax?.treatment === "REDUCED" && tax.ratePercent === 8) return "sales_8r";
  if (tax?.treatment === "REDUCED" && tax.ratePercent === 1) return "sales_1r";
  if (tax?.treatment === "EXEMPT" && tax.ratePercent === 0) return "sales_exempt";
  if (tax?.treatment === "OUT_OF_SCOPE" && tax.ratePercent === 0) return "sales_out";
  return null;
}

function revision(item: z.infer<typeof pageSchema>["items"][number]) {
  const identity = { recordId: item.id, version: item.number };
  if (item.status !== "UPSERT") return { ...identity, kind: "cancelled" as const };
  if ("kind" in item) {
    const classification = {
      ...identity,
      categoryKey: item.categoryKey,
      categoryName: item.categoryName,
      taxCategoryCode: billingTaxCategory(item.tax),
    };
    if (item.stripe) return { ...classification, ...item.stripe, kind: "stripe" as const };
    const external = item.externalBooking;
    const provider =
      external?.providerKind === "SPACEMARKET"
        ? "spacemarket"
        : external?.providerKind === "INSTABASE"
          ? "instabase"
          : null;
    return {
      ...classification,
      kind: "movement" as const,
      type: item.kind === "BILLING_REFUND" ? ("refund" as const) : ("sale" as const),
      method: paymentMethods[item.paymentMethod],
      occurredAt: item.occurredAt,
      amountYen: Math.abs(item.amountYen),
      ...(external && provider
        ? {
            booking: {
              provider,
              usageMonth: `${external.usageMonth}-01`,
              status:
                external.status === "CONFIRMED" ? ("final" as const) : ("provisional" as const),
            },
            correctsRecordId: item.correctsEntryId ?? null,
          }
        : {}),
    };
  }
  return {
    ...identity,
    kind: "movement" as const,
    type: item.type === "EXPENSE" ? ("expense" as const) : ("income" as const),
    method: paymentMethods[item.paymentMethod],
    categoryKey: item.categoryKey,
    categoryName: item.categoryName,
    occurredAt: item.occurredAt,
    amountYen: item.amountYen,
    description: item.description?.trim() || null,
    counterparty: item.type === "EXPENSE" ? item.counterpartyName?.trim() || null : null,
    taxCategoryCode: taxCategory(item),
    taxAmountYen: item.taxAmountYen,
    invoiceRegistrationNumber: item.qualifiedInvoiceNumber,
    evidence: item.evidence.map((original) => ({
      id: original.id,
      sha256: original.sha256,
      byteSize: original.sizeBytes,
      mime: original.contentType,
      kind:
        original.documentType === "RECEIPT"
          ? "receipt"
          : original.documentType === "INVOICE"
            ? item.type === "EXPENSE"
              ? "invoice_in"
              : "invoice_out"
            : "other",
      receivedOn: original.receivedOn,
      receiptMethod: original.receiptForm === "PAPER" ? "paper" : "electronic",
    })),
  } satisfies NihoAppRevision;
}

function origin(value: string | undefined): URL {
  let url: URL;
  try {
    url = new URL(value ?? "");
  } catch {
    throw new NihoAppSyncError("config");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new NihoAppSyncError("config");
  }
  return url;
}

async function readBytes(response: Response, max: number, reason: "response" | "evidence") {
  const reader = response.body?.getReader();
  if (!reader) throw new NihoAppSyncError(reason);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > max) throw new NihoAppSyncError(reason);
      chunks.push(item.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof NihoAppSyncError) throw error;
    throw new NihoAppSyncError("network");
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export function createNihoAppClient(config: ClientConfig, options: ClientOptions = {}) {
  let token: Promise<string> | undefined;
  let issuedAt = 0;
  const getToken = options.idToken ?? ((audience) => new Compute().fetchIdToken(audience));

  function spotUrl(spotId: string, path: string) {
    if (!nihoAppIdSchema.safeParse(spotId).success) throw new NihoAppSyncError("config");
    return new URL(
      `/api/internal/finance-accounting/spots/${spotId}/${path}`,
      origin(config.apiOrigin),
    );
  }

  async function get(url: URL, accept: string, hasCursor = false) {
    const audience = config.audience;
    if (!audience) throw new NihoAppSyncError("config");
    // Metadata issues an hour-long token. Refresh before expiry in a long initial sync.
    if (!token || Date.now() - issuedAt >= 45 * 60_000) {
      issuedAt = Date.now();
      token = getToken(audience).catch(() => {
        token = undefined;
        throw new NihoAppSyncError("auth");
      });
    }
    const idToken = await token;
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(url, {
        headers: { authorization: `Bearer ${idToken}`, accept },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(25_000),
      });
    } catch {
      throw new NihoAppSyncError("network");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 400 && hasCursor) throw new NihoAppSyncError("cursor");
      const denied = [401, 403, 404].includes(response.status);
      throw new NihoAppSyncError(denied ? "auth" : "network");
    }
    return response;
  }

  const readPage: NihoAppFeed["readPage"] = async ({ spotId, cursor }) => {
    const url = spotUrl(spotId, "changes");
    url.searchParams.set("limit", String(NIHO_APP_PAGE_SIZE));
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await get(url, "application/json", cursor !== null);
    const body = await readBytes(response, 2 * 1024 * 1024, "response");
    let data: unknown;
    try {
      data = JSON.parse(body.toString("utf8"));
    } catch {
      throw new NihoAppSyncError("response");
    }
    const page = pageSchema.safeParse(data);
    if (!page.success) throw new NihoAppSyncError("response");
    const normalized = nihoAppPageSchema.safeParse({
      records: page.data.items.map(revision),
      nextCursor: page.data.nextCursor,
      checkpoint: page.data.checkpoint,
    });
    if (!normalized.success) throw new NihoAppSyncError("response");
    return normalized.data;
  };

  async function readEvidence(input: { spotId: string; evidenceId: string; byteSize: number }) {
    if (!nihoAppIdSchema.safeParse(input.evidenceId).success)
      throw new NihoAppSyncError("evidence");
    const url = spotUrl(input.spotId, `evidence/${input.evidenceId}`);
    return readBytes(await get(url, "application/octet-stream"), input.byteSize, "evidence");
  }

  return { readPage, readEvidence };
}
