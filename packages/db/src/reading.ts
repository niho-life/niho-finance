/**
 * Reading of documents (20-reader §5・§7.2): the provider's proposal is stored on the document
 * (`extraction`) with its checks, and only the items the owner chooses are saved, through
 * `updateDocument`. A reading never changes the items, the links or the entries: it writes the
 * extraction, one `external_api_usage` row per external call and `document.read`; saving the
 * proposal writes `document.update`. The provider and the registry are called outside any
 * transaction.
 */
import {
  registrationStatusAt,
  type NtaLookup,
  type NtaRegistration,
} from "@niho-finance/importers";
import {
  displayDate,
  DOCUMENT_KIND_LABELS,
  formatYen,
  isCalendarDate,
  isFoodTaxCategory,
  isReducedTaxCategory,
  isValidInvoiceRegistrationNumber,
  purchaseTaxCategoryOfRate,
  resolveTaxRule,
  STANDARD_TAX_RATE_RULES,
  type CalendarDate,
  type Money,
  type TaxRateRule,
} from "@niho-finance/ledger";
import {
  estimatePurchaseTaxCategory,
  EVIDENCE_MAIL_MIME,
  MAIL_READING_MAX_BYTES,
  MAIL_READING_MAX_FILES,
  MAX_IMAGE_BYTES,
  fromStoredReading,
  isBlockingReadingIssue,
  isOverseasIssuer,
  isReadableMime,
  isMailReadableMime,
  MAIL_READABLE_MIMES,
  parseMailReading,
  normalizeIssuerName,
  parseReading,
  READABLE_MIMES,
  READER_ERROR_MESSAGES,
  ReaderError,
  type ReaderErrorCode,
  READING_ISSUE_CODES,
  readingCostNanoUsd,
  toStoredReading,
  validateReading,
  type EstimatedPurchaseTaxCategory,
  type ProviderUsage,
  type MailReading,
  type ReaderProvider,
  type Reading,
  type ReadingIssue,
  type ReadingIssueCode,
  type ReadingIssueField,
  type ReadingRatePercent,
  type ReadingRegistry,
  type RegistrationStatusAtDate,
  type StoredReading,
} from "@niho-finance/reader";
import { Prisma, type EvidenceDisposition, type Partner } from "./prisma";
import { z } from "zod";
import { recordApiUsage, type ApiUsageCall } from "./api-usage";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { DOCUMENT_EVIDENCE_SCOPE } from "./document-split-scope";
import { fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { updateDocument, type DocumentDetail } from "./documents";
import { DOCUMENT_INBOX_WHERE } from "./documents";
import { loadTaxRules } from "./entries";
import {
  evidenceIssuerKey,
  findSameEvidence,
  lockEvidenceIssuer,
  normalizeEvidenceNumber,
  relateEvidence,
} from "./evidence-correspondence";
import { requireExpenseUser } from "./expense-approver";
import type { ExpenseReportActor } from "./expense-reports";
import { classifyEvidence, evidenceRegistrationNumber } from "./evidence-review";
import { loadExpenseCategoryAccounts } from "./expense-category";
import { SettingsError } from "./errors";
import {
  lookupErrors,
  lookupProvider,
  lookupRegistrations,
  partnerRegistrationAt,
  REGISTRY_LOOKUP_FAILED,
} from "./registry-check";
import {
  documentReadingApplySchema,
  documentReadingSchema,
  READING_PROPOSAL_FIELDS,
  type DocumentReadingApplyInput,
  type DocumentReadingInput,
  type ReadingProposalField,
} from "./schemas/reading";
import { type DocumentUpdateInput } from "./schemas/documents";
import type { WriteOptions } from "./settings";
import { runInTransaction, type Tx } from "./transaction";

export {
  API_USAGE_SERVICES,
  recordApiUsage,
  summarizeApiUsage,
  type ApiUsageCall,
  type ApiUsageRow,
  type ApiUsageService,
  type ApiUsageSummary,
} from "./api-usage";

const NOT_FOUND = "証憑が見つかりません。画面を読み込み直してください";
const VOIDED_IS_NOT_READ = "無効にした証憑は読み取れません";
const VOIDED_IS_FIXED = "無効にした証憑は変えられません。必要なら差し替えてください";
const NO_PROPOSAL = "保存できる提案がありません。読み取り直してください";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The registry lookup made while reading (20-reader §6). */
export interface StoredRegistry {
  number: string;
  /** `false`: the publication has no such number. */
  found: boolean;
  /** On the transaction date (the reading day when the date was not read). */
  status: "registered" | "not_registered";
  /** The published name. */
  name: string | null;
  registeredOn: CalendarDate | null;
  /** Expiry or revocation: not registered from this day. */
  endedOn: CalendarDate | null;
  endReason: "expired" | "revoked" | null;
  /** ISO 8601. */
  checkedAt: string;
}

/** `document.extraction`, version 1 (20-reader §7.1). Every key is present; absent ones are null. */
export interface DocumentExtraction {
  version: 1;
  status: "proposed" | "failed";
  /** ISO 8601. */
  readAt: string;
  provider: string;
  model: string;
  /** Set when proposed. */
  reading: StoredReading | null;
  issues: ReadingIssue[];
  /** `null`: not looked up (no application ID, a malformed number) or the lookup failed. */
  registry: StoredRegistry | null;
  registryError: string | null;
  /** Set when failed (owner-facing). */
  error: string | null;
}

export interface DocumentReadingDeps {
  reader: ReaderProvider;
  /** The stored file (the storage's `read`). */
  readFile: (storageKey: string) => Promise<Uint8Array>;
  /**
   * A smaller copy of an image over `MAX_IMAGE_BYTES`, for the provider only; the stored file and
   * the record stay as they are. Without it such an image is `too_large`.
   */
  shrinkImage?: (bytes: Uint8Array) => Promise<{ bytes: Uint8Array; mime: "image/jpeg" }>;
  /** `null` without the application ID: only the format and the check digit are checked. */
  registry: NtaLookup | null;
  /** Defaults to today in Japan (the validation's 未来 / 2 年以上前). */
  today?: CalendarDate;
}

/** The kind of a failure, for the log (20-reader §5.3): no message, no content. */
export interface DocumentReadingFailure {
  code: ReaderErrorCode;
  httpStatus: number | null;
}

export interface DocumentReadingResult {
  status: "proposed" | "failed";
  issues: ReadingIssue[];
  /** Why it failed (owner-facing). */
  error?: string;
  /** Set by `performDocumentReading` when it failed. */
  failure?: DocumentReadingFailure;
}

export interface DocumentReadingRecord {
  documentId: string;
  leaseId?: string;
  extraction: DocumentExtraction;
  /** The external calls of this reading (the provider's, the registry's). */
  usage: readonly ApiUsageCall[];
  /** Present for a combined mail call; persisted on the mail and applied to its attachments. */
  mailReading?: MailReading;
  mailRegistries?: ReadonlyMap<string, { registry: StoredRegistry | null; error: string | null }>;
  /** A combined mail exceeding the provider capacity can still be read as separate attachments. */
  releaseMailAttachments?: boolean;
  /** Defaults to today in Japan. */
  today?: CalendarDate;
}

export interface ReadingDuplicate {
  documentId: string;
  /** The file name, else 種別 and date. */
  label: string;
}

/** A row of the proposal table (20-reader §10.1). Values are canonical strings. */
export interface ProposalRow {
  field: ReadingProposalField;
  /**
   * kind: the code; txnDate: YYYY-MM-DD; amount: decimal yen; partner: a partner's ID, or the
   * free-text name when `partnerMatch` is `null`; invoiceRegistrationNumber: T + 13 digits; note.
   */
  proposed: string | null;
  current: string | null;
  /** As shown: 種別の名前, `2026/10/05`, `3,980`, the partner's name, the number, the note. */
  proposedLabel: string | null;
  currentLabel: string | null;
  same: boolean;
  /** Proposed, different from the current value, without an `error` issue, not voided. */
  selectable: boolean;
  /** Selectable and the current value is empty. */
  defaultChecked: boolean;
  /** How the partner was matched (partner row only). */
  partnerMatch: "registration_number" | "name" | null;
}

export interface ProposalRate {
  ratePercent: ReadingRatePercent;
  inclusiveAmount: Money;
  taxAmount: Money | null;
  estimatedTaxCategory: EstimatedPurchaseTaxCategory | null;
  /** The deductible ratio of the estimated category on the transaction date. */
  deductiblePercent: number | null;
}

export interface ReadingProposal {
  status: "proposed" | "failed";
  readAt: Date;
  provider: string;
  model: string;
  error: string | null;
  issues: ReadingIssue[];
  /** A precise non-JPY total for display only. */
  foreignAmount: { currency: string; amount: string } | null;
  /** The active expense account of the reading's category (20-reader §10.5). */
  suggestedAccountId: string | null;
  rows: ProposalRow[];
  rates: ProposalRate[];
  registry: StoredRegistry | null;
  registryError: string | null;
  /** What the estimate used: the lookup, else the matched partner's stored registration. */
  registrationStatus: RegistrationStatusAtDate;
  /** An issuer outside Japan without a registration, in a taxable period: no input tax credit. */
  overseasUnregistered: boolean;
  /** Every proposed item equals the current value (提案はすべて保存済みです). */
  allSaved: boolean;
  voided: boolean;
}

/** 一覧の状態の欄: 提案あり / 要確認 / 読み取れず, and 保存済み when nothing is left to save. */
export type ReadingState =
  "awaiting_original" | "queued" | "reading" | "proposed" | "needs_review" | "failed" | "saved";

export interface UnreadInboxDocument {
  id: string;
  originalName: string | null;
  mime: string;
}

export const READING_PROPOSAL_FIELD_LABELS: Readonly<Record<ReadingProposalField, string>> = {
  kind: "種別",
  txnDate: "取引年月日",
  amount: "金額",
  partner: "取引先",
  invoiceRegistrationNumber: "登録番号",
  note: "メモ",
};

// ---------------------------------------------------------------------------
// The stored extraction
// ---------------------------------------------------------------------------

const ISSUE_FIELDS = [
  "documentType",
  "transactionDate",
  "totalAmount",
  "rates",
  "registrationNumber",
  "issuerName",
  "currency",
] as const satisfies readonly ReadingIssueField[];

/** The proposal item an issue blocks when it is an `error`. */
const PROPOSAL_FIELD_OF_ISSUE: Readonly<Record<ReadingIssueField, ReadingProposalField | null>> = {
  documentType: "kind",
  transactionDate: "txnDate",
  totalAmount: "amount",
  currency: "amount",
  rates: null,
  registrationNumber: "invoiceRegistrationNumber",
  issuerName: "partner",
};

/**
 * Warnings that make an item's proposal doubtful (a misread year, a total the rate lines do not
 * add up to, a number the registry does not know): the item stays selectable but is not checked
 * by default, so that 提案を保存 never saves it without the owner looking.
 */
const DOUBTFUL_FIELD_OF_ISSUE: Readonly<Partial<Record<ReadingIssueCode, ReadingProposalField>>> = {
  date_future: "txnDate",
  date_old: "txnDate",
  total_range: "amount",
  rates_sum: "amount",
  registration_not_found: "invoiceRegistrationNumber",
};

const calendarDateSchema = z.custom<CalendarDate>((value) => isCalendarDate(value));

const storedIssueSchema = z.object({
  code: z.enum(READING_ISSUE_CODES),
  severity: z.enum(["error", "warning"]),
  field: z.enum(ISSUE_FIELDS).nullable(),
  message: z.string(),
});

const storedRegistrySchema = z.object({
  number: z.string(),
  found: z.boolean(),
  status: z.enum(["registered", "not_registered"]),
  name: z.string().nullable(),
  registeredOn: calendarDateSchema.nullable(),
  endedOn: calendarDateSchema.nullable(),
  endReason: z.enum(["expired", "revoked"]).nullable(),
  checkedAt: z.string(),
});

const extractionSchema = z.object({
  version: z.literal(1),
  status: z.enum(["proposed", "failed"]),
  readAt: z.string().refine((value) => !Number.isNaN(Date.parse(value))),
  provider: z.string(),
  model: z.string(),
  reading: z.unknown().optional(),
  issues: z.array(storedIssueSchema).optional(),
  registry: storedRegistrySchema.nullish(),
  registryError: z.string().nullish(),
  error: z.string().nullish(),
});

/** Checks `document.extraction`; `null` when it is missing, of another version or broken. */
export function parseDocumentExtraction(json: unknown): DocumentExtraction | null {
  const parsed = extractionSchema.safeParse(json);
  if (!parsed.success) return null;
  const value = parsed.data;
  let reading: StoredReading | null = null;
  if (value.reading !== undefined && value.reading !== null) {
    const restored = fromStoredReading(value.reading);
    if (!restored) return null;
    reading = toStoredReading(restored);
  }
  if (value.status === "proposed" && reading === null) return null;
  if (value.status === "failed" && !value.error) return null;
  return {
    version: 1,
    status: value.status,
    readAt: value.readAt,
    provider: value.provider,
    model: value.model,
    reading,
    issues: value.issues ?? [],
    registry: value.registry ?? null,
    registryError: value.registryError ?? null,
    error: value.error ?? null,
  };
}

/**
 * The rate of food written on a read document, which decides its 税区分 (02 §3); `null` without
 * one and with both 8% and 1%, which do not say the rate of a line.
 */
export function documentFoodRate(extraction: unknown): number | null {
  const rates = parseDocumentExtraction(extraction)?.reading?.rates ?? [];
  const food = new Set(
    rates.flatMap(({ ratePercent }) => {
      const code = purchaseTaxCategoryOfRate(ratePercent) ?? "";
      return isReducedTaxCategory(code) || isFoodTaxCategory(code) ? [ratePercent] : [];
    }),
  );
  return food.size === 1 ? [...food][0]! : null;
}

function readingOf(extraction: DocumentExtraction): Reading | null {
  return extraction.reading === null ? null : fromStoredReading(extraction.reading);
}

/** The validation's view of the lookup: `undefined` not looked up, `null` not published. */
function readingRegistryOf(registry: StoredRegistry | null): ReadingRegistry | null | undefined {
  if (registry === null) return undefined;
  if (!registry.found) return null;
  return {
    status: registry.status,
    name: registry.name,
    registeredOn: registry.registeredOn,
    endedOn: registry.endedOn,
    endReason: registry.endReason,
  };
}

function toStoredRegistry(
  number: string,
  registration: NtaRegistration | null,
  date: CalendarDate,
  checkedAt: Date,
): StoredRegistry {
  return {
    number,
    found: registration !== null,
    status: registrationStatusAt(registration, date),
    name: registration?.name ?? null,
    registeredOn: registration?.registeredOn ?? null,
    endedOn: registration?.endedOn ?? null,
    endReason: registration?.endReason ?? null,
    checkedAt: checkedAt.toISOString(),
  };
}

/** `document.read`: what was read, never the whole proposal (the next reading overwrites it). */
function readingAuditSummary(extraction: DocumentExtraction): Record<string, unknown> {
  const head = {
    status: extraction.status,
    provider: extraction.provider,
    model: extraction.model,
  };
  const { reading } = extraction;
  if (extraction.status === "failed" || reading === null)
    return { ...head, error: extraction.error };
  return {
    ...head,
    issues: extraction.issues.map((issue) => issue.code),
    reading: {
      role: reading.role,
      recipientName: reading.recipientName,
      documentNumber: reading.documentNumber,
      referencedNumber: reading.referencedNumber,
      transactionDate: reading.transactionDate,
      totalAmount: reading.totalAmount,
      ...(reading.foreignAmount ? { foreignAmount: reading.foreignAmount } : {}),
      currency: reading.currency,
      registrationNumber: reading.registrationNumber,
      issuerName: reading.issuerName,
    },
    ...(extraction.registryError === null ? {} : { registryError: extraction.registryError }),
  };
}

function resultOf(extraction: DocumentExtraction): DocumentReadingResult {
  return {
    status: extraction.status,
    issues: extraction.issues,
    ...(extraction.error === null ? {} : { error: extraction.error }),
  };
}

/** What a reading returns when the photo was cancelled meanwhile (13 §4.2): nothing is stored. */
export const DISCARDED_READING: DocumentReadingResult = {
  status: "failed",
  issues: [],
  error: "証憑を取り消したため、読み取り結果は保存していません",
};

// ---------------------------------------------------------------------------
// Documents and partners
// ---------------------------------------------------------------------------

const proposalDocumentSelect = {
  id: true,
  kind: true,
  status: true,
  discardedAt: true,
  txnDate: true,
  amount: true,
  partnerId: true,
  partnerName: true,
  invoiceRegistrationNumber: true,
  note: true,
  extraction: true,
  evidenceDisposition: true,
  relatedEvidenceId: true,
  evidenceIssuerKey: true,
  evidenceIssuerName: true,
  evidenceNumber: true,
  evidenceReference: true,
  evidenceNumbersEdited: true,
  expenseDecision: true,
  partner: { select: { name: true } },
} satisfies Prisma.DocumentSelect;

type ProposalDocument = Prisma.DocumentGetPayload<{ select: typeof proposalDocumentSelect }>;

/** Locks the document row until the transaction ends (as `updateDocument` does). */
async function lockProposalDocument(tx: Tx, id: string): Promise<ProposalDocument> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "document" WHERE "id" = ${id} FOR UPDATE`;
  const row =
    locked.length > 0
      ? await tx.document.findUnique({ where: { id }, select: proposalDocumentSelect })
      : null;
  if (!row) throw new SettingsError(NOT_FOUND);
  return row;
}

const matchablePartnerSelect = {
  id: true,
  name: true,
  invoiceRegistrationNumber: true,
  invoiceRegistrationStatus: true,
  invoiceRegisteredOn: true,
  invoiceRegistrationEndedOn: true,
} satisfies Prisma.PartnerSelect;

export type MatchablePartner = Pick<
  Partner,
  | "id"
  | "name"
  | "invoiceRegistrationNumber"
  | "invoiceRegistrationStatus"
  | "invoiceRegisteredOn"
  | "invoiceRegistrationEndedOn"
>;

export interface ReadingPartnerMatch {
  partner: MatchablePartner;
  by: "registration_number" | "name";
}

async function loadMatchablePartners(db: Db): Promise<MatchablePartner[]> {
  return db.partner.findMany({
    where: { isActive: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: matchablePartnerSelect,
  });
}

/**
 * The partner of the master the issuer is (20-reader §5.1): ① an active partner with the same
 * registration number, ② one whose name is the same after `normalizeIssuerName`; else `null`
 * (the issuer's name is proposed as free text).
 */
export function matchReadingPartner(
  reading: Pick<StoredReading, "registrationNumber" | "issuerName">,
  partners: readonly MatchablePartner[],
): ReadingPartnerMatch | null {
  const number = reading.registrationNumber;
  if (number !== null) {
    const partner = partners.find((candidate) => candidate.invoiceRegistrationNumber === number);
    if (partner) return { partner, by: "registration_number" };
  }
  const name = reading.issuerName === null ? "" : normalizeIssuerName(reading.issuerName);
  if (name !== "") {
    const partner = partners.find((candidate) => normalizeIssuerName(candidate.name) === name);
    if (partner) return { partner, by: "name" };
  }
  return null;
}

// ---------------------------------------------------------------------------
// The proposal
// ---------------------------------------------------------------------------

interface FieldValue {
  value: string | null;
  label: string | null;
}

const NONE: FieldValue = { value: null, label: null };

function dateValue(date: CalendarDate | null): FieldValue {
  return date === null ? NONE : { value: date, label: displayDate(date) };
}

function amountValue(amount: string | null): FieldValue {
  return amount === null ? NONE : { value: amount, label: formatYen(BigInt(amount)) };
}

function textValue(text: string | null): FieldValue {
  return { value: text, label: text };
}

function proposedValues(
  reading: StoredReading,
  match: ReadingPartnerMatch | null,
): Record<ReadingProposalField, FieldValue> {
  const kind =
    reading.documentType === "receipt"
      ? "receipt"
      : reading.documentType === "invoice"
        ? "invoice_in"
        : null;
  return {
    kind: kind === null ? NONE : { value: kind, label: DOCUMENT_KIND_LABELS[kind] },
    txnDate: dateValue(reading.transactionDate),
    // Amounts in another currency are not proposed (the owner converts them).
    amount: amountValue(reading.currency === "JPY" ? reading.totalAmount : null),
    partner: match
      ? { value: match.partner.id, label: match.partner.name }
      : textValue(reading.issuerName),
    invoiceRegistrationNumber: textValue(reading.registrationNumber),
    note: textValue(reading.description),
  };
}

function currentValues(document: ProposalDocument): Record<ReadingProposalField, FieldValue> {
  return {
    kind: { value: document.kind, label: DOCUMENT_KIND_LABELS[document.kind] },
    txnDate: dateValue(fromDbDateOrNull(document.txnDate)),
    amount: amountValue(document.amount === null ? null : document.amount.toString()),
    partner: {
      value: document.partnerId ?? document.partnerName,
      label: document.partner?.name ?? document.partnerName,
    },
    invoiceRegistrationNumber: textValue(document.invoiceRegistrationNumber),
    note: textValue(document.note),
  };
}

function proposalRows(
  document: ProposalDocument,
  extraction: DocumentExtraction,
  match: ReadingPartnerMatch | null,
): ProposalRow[] {
  const blocked = new Set<ReadingProposalField>();
  const doubtful = new Set<ReadingProposalField>();
  for (const issue of extraction.issues) {
    const unsure = DOUBTFUL_FIELD_OF_ISSUE[issue.code];
    if (unsure) doubtful.add(unsure);
    if (issue.severity !== "error" || issue.field === null) continue;
    const field = PROPOSAL_FIELD_OF_ISSUE[issue.field];
    if (field) blocked.add(field);
  }
  const voided = document.status === "voided";
  const current = currentValues(document);
  const proposed = extraction.reading ? proposedValues(extraction.reading, match) : null;
  return READING_PROPOSAL_FIELDS.map((field) => {
    const offer = proposed?.[field] ?? NONE;
    const now = current[field];
    const same = offer.value !== null && offer.value === now.value;
    const selectable = offer.value !== null && !same && !blocked.has(field) && !voided;
    return {
      field,
      proposed: offer.value,
      current: now.value,
      proposedLabel: offer.label,
      currentLabel: now.label,
      same,
      selectable,
      defaultChecked: selectable && now.value === null && !doubtful.has(field),
      partnerMatch: field === "partner" && offer.value !== null ? (match?.by ?? null) : null,
    };
  });
}

export function expenseReadingFields(document: ProposalDocument) {
  const extraction = parseDocumentExtraction(document.extraction);
  const reading = extraction?.reading;
  if (
    !reading ||
    extraction.status !== "proposed" ||
    reading.currency !== "JPY" ||
    !reading.legible
  )
    return null;
  const rows = proposalRows(document, extraction, null);
  const value = (field: ReadingProposalField) =>
    rows.find((row) => row.field === field && (row.defaultChecked || row.same))?.proposed ?? null;
  const amount = value("amount");
  const rates = reading.rates.filter((rate) => purchaseTaxCategoryOfRate(rate.ratePercent));
  const validRates =
    amount &&
    rates.length === reading.rates.length &&
    rates.every((rate) => BigInt(rate.inclusiveAmount) > 0n) &&
    rates.reduce((sum, rate) => sum + BigInt(rate.inclusiveAmount), 0n) === BigInt(amount) &&
    !extraction.issues.some((issue) => issue.field === "rates" || issue.code === "rates_sum");
  return {
    date: value("txnDate"),
    amount,
    partnerName: value("partner"),
    registrationNumber: evidenceRegistrationNumber(reading.registrationNumber),
    rates: validRates
      ? rates.map((rate) => ({ rate: rate.ratePercent, amount: rate.inclusiveAmount }))
      : [],
  };
}

export async function loadExpenseReadings(db: Db, ids: string[], actor: ExpenseReportActor) {
  await requireExpenseUser(db, actor);
  if (ids.length > 20) throw new SettingsError("一度に確認できる領収書は20件までです");
  const accounting = actor.role === "accountant" || actor.role === "owner";
  const documents = await db.document.findMany({
    where: {
      id: { in: ids },
      status: { not: "voided" },
      OR: [
        { expenseUploaderId: actor.id, uploadedBy: actor.email },
        {
          expenseDrafts: {
            some: {
              report: {
                OR: [
                  {
                    status: { in: ["draft", "returned"] },
                    OR: [
                      { claimantId: actor.id },
                      ...(accounting ? [{ createdBy: actor.email }] : []),
                    ],
                  },
                  ...(accounting ? [{ status: "pending" as const }] : []),
                ],
              },
            },
          },
        },
      ],
    },
    select: proposalDocumentSelect,
  });
  const states = await loadReadingStates(
    db,
    documents.map((row) => row.id),
  );
  return documents.map((document) => {
    const state = states.get(document.id);
    if (state === "queued" || state === "reading") return { id: document.id, state: "reading" };
    const fields =
      state === "proposed" || state === "saved" ? expenseReadingFields(document) : null;
    return fields
      ? { id: document.id, state: "ready", ...fields }
      : { id: document.id, state: "manual" };
  });
}

function isAllSaved(rows: readonly ProposalRow[]): boolean {
  const proposed = rows.filter((row) => row.proposed !== null);
  return proposed.length > 0 && proposed.every((row) => row.same);
}

function proposalRates(
  reading: StoredReading,
  status: RegistrationStatusAtDate,
  date: CalendarDate,
  rules: Iterable<TaxRateRule>,
  overseas: boolean,
): ProposalRate[] {
  return reading.rates.map((rate) => {
    const estimated = estimatePurchaseTaxCategory(rate.ratePercent, status, overseas);
    const rule = estimated === null ? undefined : resolveTaxRule(estimated, date, rules);
    return {
      ratePercent: rate.ratePercent,
      inclusiveAmount: BigInt(rate.inclusiveAmount),
      taxAmount: rate.taxAmount === null ? null : BigInt(rate.taxAmount),
      estimatedTaxCategory: estimated,
      deductiblePercent: rule?.deductiblePercent ?? null,
    };
  });
}

async function taxCreditAppliesOn(db: Db, date: CalendarDate): Promise<boolean> {
  const day = toDbDate(date);
  const years = await db.fiscalYear.findMany({
    where: { startDate: { lte: day }, endDate: { gte: day } },
    select: { consumptionTax: true },
    take: 2,
  });
  return years.length !== 1 || years[0]?.consumptionTax !== "exempt";
}

function proposalContext(db: Db) {
  let partners: ReturnType<typeof loadMatchablePartners> | undefined;
  let rules: ReturnType<typeof loadTaxRules> | undefined;
  const taxPeriods = new Map<CalendarDate, Promise<boolean>>();
  let categoryAccounts: ReturnType<typeof loadExpenseCategoryAccounts> | undefined;
  return {
    categoryAccounts: () => (categoryAccounts ??= loadExpenseCategoryAccounts(db)),
    partners: () => (partners ??= loadMatchablePartners(db)),
    rules: () => (rules ??= loadTaxRules(db)),
    taxApplies: (date: CalendarDate) => {
      let result = taxPeriods.get(date);
      if (!result) {
        result = taxCreditAppliesOn(db, date);
        taxPeriods.set(date, result);
      }
      return result;
    },
  };
}

async function proposalOf(
  db: Db,
  document: ProposalDocument,
  context = proposalContext(db),
): Promise<ReadingProposal | null> {
  const extraction = parseDocumentExtraction(document.extraction);
  if (!extraction) return null;
  const { reading } = extraction;
  const match = reading ? matchReadingPartner(reading, await context.partners()) : null;
  const rows = proposalRows(document, extraction, match);

  let rates: ProposalRate[] = [];
  let registrationStatus: RegistrationStatusAtDate = "unknown";
  let taxCreditApplicable = true;
  let overseas = false;
  if (reading) {
    overseas = isOverseasIssuer(reading);
    const date = reading.transactionDate ?? todayInJapan();
    taxCreditApplicable = await context.taxApplies(date);
    if (reading.registrationNumber === null) registrationStatus = "not_registered";
    else if (extraction.registry) registrationStatus = extraction.registry.status;
    else if (match) registrationStatus = partnerRegistrationAt(match.partner, date);
    if (taxCreditApplicable && reading.currency === "JPY") {
      const stored = await context.rules();
      rates = proposalRates(
        reading,
        registrationStatus,
        date,
        stored.length > 0 ? stored : STANDARD_TAX_RATE_RULES,
        overseas,
      );
    }
  }
  return {
    status: extraction.status,
    readAt: new Date(extraction.readAt),
    provider: extraction.provider,
    model: extraction.model,
    error: extraction.error,
    issues: taxCreditApplicable
      ? extraction.issues
      : extraction.issues.filter(
          ({ code }) =>
            ![
              "rates_missing",
              "rate_tax",
              "registration_format",
              "registration_check_digit",
              "registration_not_found",
              "registration_inactive",
            ].includes(code),
        ),
    suggestedAccountId: reading?.expenseCategory
      ? ((await context.categoryAccounts()).get(reading.expenseCategory) ?? null)
      : null,
    foreignAmount:
      reading?.foreignAmount === null || reading?.foreignAmount === undefined
        ? null
        : { currency: reading.currency, amount: reading.foreignAmount },
    rows,
    rates,
    registry: extraction.registry,
    registryError: extraction.registryError,
    registrationStatus,
    overseasUnregistered:
      taxCreditApplicable && overseas && registrationStatus === "not_registered",
    allSaved: isAllSaved(rows),
    voided: document.status === "voided",
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The stored extraction of a document, checked; `null` when missing, old or broken. */
export async function getDocumentReading(
  db: Db,
  documentId: string,
): Promise<DocumentExtraction | null> {
  const row = await db.document.findUnique({
    where: { id: documentId },
    select: { extraction: true },
  });
  return row ? parseDocumentExtraction(row.extraction) : null;
}

/** The proposal section of the detail (20-reader §10.1); `null` when the document was not read. */
export async function buildReadingProposal(
  db: Db,
  documentId: string,
): Promise<ReadingProposal | null> {
  const document = await db.document.findUnique({
    where: { id: documentId },
    select: proposalDocumentSelect,
  });
  return document ? proposalOf(db, document) : null;
}

/** Load proposals with shared partner, tax-rule and period lookups for the action list. */
export async function loadReadingProposals(db: Db, documentIds: string[]) {
  const documents = await db.document.findMany({
    where: { id: { in: documentIds } },
    select: proposalDocumentSelect,
  });
  const context = proposalContext(db);
  const results = new Map<string, ReadingProposal | null>();
  for (const document of documents) {
    results.set(document.id, await proposalOf(db, document, context));
  }
  return results;
}

/**
 * Other documents (not voided) with the same date and total and the same issuer (20-reader §4):
 * the same registration number, or the same name after `normalizeIssuerName`. A document counts
 * by its items (取引先・登録番号, the partner's number) or by its own reading.
 */
export async function findReadingDuplicates(
  db: Db,
  input: {
    documentId: string;
    txnDate: CalendarDate | null;
    amount: Money | null;
    registrationNumber: string | null;
    issuerName: string | null;
    excludeIds?: readonly string[];
  },
): Promise<ReadingDuplicate[]> {
  const { txnDate, amount, registrationNumber } = input;
  const name = input.issuerName === null ? "" : normalizeIssuerName(input.issuerName);
  if (txnDate === null || amount === null || (registrationNumber === null && name === "")) {
    return [];
  }
  const sourceLinks = await db.documentLink.findMany({
    where: { documentId: input.documentId },
    select: { journalEntryId: true, walletTransactionId: true, invoiceId: true },
  });
  const source = await db.document.findUnique({
    where: { id: input.documentId },
    select: { relatedEvidenceId: true },
  });
  const rootId = source?.relatedEvidenceId ?? input.documentId;
  const rows = await db.document.findMany({
    where: {
      id: { notIn: [input.documentId, ...(input.excludeIds ?? [])] },
      status: { not: "voided" },
      ...DOCUMENT_EVIDENCE_SCOPE,
      OR: [
        { txnDate: toDbDate(txnDate), amount },
        {
          AND: [
            { extraction: { path: ["reading", "transactionDate"], equals: txnDate } },
            { extraction: { path: ["reading", "totalAmount"], equals: amount.toString() } },
            { extraction: { path: ["reading", "currency"], equals: "JPY" } },
          ],
        },
      ],
    },
    orderBy: [{ uploadedAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      relatedEvidenceId: true,
      kind: true,
      staging: true,
      originalName: true,
      partnerName: true,
      invoiceRegistrationNumber: true,
      extraction: true,
      partner: { select: { name: true, invoiceRegistrationNumber: true } },
      links: {
        select: { journalEntryId: true, walletTransactionId: true, invoiceId: true },
      },
    },
  });
  return rows
    .filter((row) => {
      if ((row.relatedEvidenceId ?? row.id) === rootId) return false;
      if (documentsShareRecordedTransaction(sourceLinks, row.links)) return false;
      const read = parseDocumentExtraction(row.extraction)?.reading ?? null;
      const numbers = [
        row.invoiceRegistrationNumber,
        row.partner?.invoiceRegistrationNumber,
        read?.registrationNumber,
      ];
      if (registrationNumber !== null && numbers.includes(registrationNumber)) return true;
      const names = [row.partner?.name, row.partnerName, read?.issuerName];
      return (
        name !== "" &&
        names.some((other) => typeof other === "string" && normalizeIssuerName(other) === name)
      );
    })
    .map((row) => ({
      documentId: row.id,
      // The label is stored in the other document's reading: a photo that may still be cancelled
      // (13 §4.2) does not leave its file name there.
      label:
        (row.staging === "staged" ? null : row.originalName) ??
        `${DOCUMENT_KIND_LABELS[row.kind]} ${displayDate(txnDate)}`,
    }));
}

export interface DocumentTransactionLink {
  journalEntryId: string | null;
  walletTransactionId: string | null;
  invoiceId: string | null;
}

/** True only when two documents are explicitly tied to the same recorded transaction. */
export function documentsShareRecordedTransaction(
  left: readonly DocumentTransactionLink[],
  right: readonly DocumentTransactionLink[],
): boolean {
  const keys = new Set(
    left.flatMap((link) =>
      link.journalEntryId
        ? [`entry:${link.journalEntryId}`]
        : link.walletTransactionId
          ? [`statement:${link.walletTransactionId}`]
          : link.invoiceId
            ? [`invoice:${link.invoiceId}`]
            : [],
    ),
  );
  return right.some((link) =>
    link.journalEntryId
      ? keys.has(`entry:${link.journalEntryId}`)
      : link.walletTransactionId
        ? keys.has(`statement:${link.walletTransactionId}`)
        : link.invoiceId
          ? keys.has(`invoice:${link.invoiceId}`)
          : false,
  );
}

/**
 * The inbox of S6: not voided, unlinked or unsorted, never the file of an import. The same
 * condition as `INBOX_WHERE` of `documents.ts` (`countInboxDocuments`).
 */
/** Inbox documents the provider can read and that were never read (failed readings count as read). */
function unreadInboxWhere(ids?: readonly string[]): Prisma.DocumentWhereInput {
  return {
    AND: [
      DOCUMENT_INBOX_WHERE,
      ...(ids ? [{ id: { in: [...ids] } }] : []),
      {
        OR: [
          { mime: { in: [...READABLE_MIMES] } },
          { mime: EVIDENCE_MAIL_MIME, emailReception: { is: { readAsMessage: true } } },
        ],
      },
      { extraction: { equals: Prisma.AnyNull } },
      {
        OR: [
          { autoReadQueuedAt: null },
          { autoReadQueuedAt: { lte: new Date(Date.now() - 5 * 60_000) } },
        ],
      },
    ],
  };
}

/** 受信箱の一括読み取り (20-reader §10.2): oldest upload first. */
export async function listUnreadInboxDocuments(
  db: Db,
  options: { limit: number; ids?: readonly string[] },
): Promise<UnreadInboxDocument[]> {
  return db.document.findMany({
    where: unreadInboxWhere(options.ids),
    orderBy: [{ uploadedAt: "asc" }, { id: "asc" }],
    take: Math.max(1, Math.trunc(options.limit)),
    select: { id: true, originalName: true, mime: true },
  });
}

export async function countUnreadInboxDocuments(db: Db, ids?: readonly string[]): Promise<number> {
  return db.document.count({ where: unreadInboxWhere(ids) });
}

/** The reading state of each read document of `ids` (unread ones are absent). */
export async function loadReadingStates(
  db: Db,
  ids: readonly string[],
): Promise<Map<string, ReadingState>> {
  const states = new Map<string, ReadingState>();
  if (ids.length === 0) return states;
  const documents = await db.document.findMany({
    where: { id: { in: [...ids] }, discardedAt: null },
    select: {
      ...proposalDocumentSelect,
      autoReadQueuedAt: true,
      autoReadError: true,
      readLeaseUntil: true,
      emailReception: {
        select: {
          needsOriginal: true,
          attachments: {
            where: {
              disposition: { not: "other" },
              document: { status: { not: "voided" } },
            },
            select: { documentId: true },
            take: 1,
          },
        },
      },
    },
  });
  let partners: MatchablePartner[] | null = null;
  for (const document of documents) {
    const extraction = parseDocumentExtraction(document.extraction);
    if (document.readLeaseUntil && document.readLeaseUntil.getTime() > Date.now()) {
      states.set(document.id, "reading");
      continue;
    }
    if (document.autoReadError) {
      states.set(document.id, "failed");
      continue;
    }
    if (!extraction) {
      if (document.autoReadQueuedAt) {
        states.set(
          document.id,
          Date.now() - document.autoReadQueuedAt.getTime() > 5 * 60_000 ? "failed" : "queued",
        );
      } else if (
        document.emailReception?.needsOriginal &&
        !document.emailReception.attachments.length
      ) {
        states.set(document.id, "awaiting_original");
      }
      continue;
    }
    if (extraction.status === "failed" || extraction.reading === null) {
      states.set(document.id, "failed");
      continue;
    }
    partners ??= await loadMatchablePartners(db);
    const match = matchReadingPartner(extraction.reading, partners);
    let state: ReadingState = extraction.issues.some(
      (issue) =>
        isBlockingReadingIssue(issue) &&
        (!document.emailReception || !MAIL_ADVISORY_ISSUES.has(issue.code)),
    )
      ? "needs_review"
      : "proposed";
    if (
      document.emailReception?.needsOriginal &&
      !document.emailReception.attachments.length &&
      (extraction.reading.documentType === "other" ||
        !extraction.reading.transactionDate ||
        (extraction.reading.totalAmount === null && !extraction.reading.foreignAmount))
    )
      state = "awaiting_original";
    if (state === "proposed" && isAllSaved(proposalRows(document, extraction, match)))
      state = "saved";
    states.set(document.id, state);
  }
  return states;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

const MAIL_ADVISORY_ISSUES = new Set<ReadingIssueCode>([
  "rates_missing",
  "rate_tax",
  "registration_format",
  "registration_check_digit",
  "registration_not_found",
  "registration_inactive",
]);

async function recordEvidenceFields(
  tx: Tx,
  document: ProposalDocument,
  reading: Reading,
  mail: {
    readAsMessage: boolean;
    skippedAttachments: number;
    attachments: { documentId: string }[];
  } | null,
  issuerKey: string | null,
  actor: string,
): Promise<string[]> {
  if (mail?.readAsMessage && reading.role === "multiple_transactions") {
    await tx.documentEmail.update({
      where: { documentId: document.id },
      data: { readAsMessage: false, needsOriginal: false, originalDueDate: null },
    });
    return mail.attachments.map(({ documentId }) => documentId);
  }
  const company = await tx.company.findFirst({
    select: { name: true, invoiceRegistrationNumber: true },
  });
  let disposition: EvidenceDisposition | null = classifyEvidence(reading, company);
  if (document.evidenceNumbersEdited) issuerKey = document.evidenceIssuerKey ?? issuerKey;
  const evidenceNumber = document.evidenceNumbersEdited
    ? document.evidenceNumber
    : normalizeEvidenceNumber(reading.documentNumber);
  const evidenceReference = document.evidenceNumbersEdited
    ? document.evidenceReference
    : normalizeEvidenceNumber(reading.referencedNumber);
  const total =
    reading.currency === "JPY" &&
    reading.totalAmount !== null &&
    reading.totalAmount > 0n &&
    reading.totalAmount <= 100_000_000n
      ? reading.totalAmount
      : null;
  const transaction = reading.documentType === "receipt" || reading.documentType === "invoice";
  const date = reading.transactionDate ? toDbDate(reading.transactionDate) : null;
  let relatedId = document.relatedEvidenceId;
  const reminders: string[] = [];
  const submitted = await tx.cardReceipt.count({
    where: { documentId: document.id, status: "submitted" },
  });
  if (
    !submitted &&
    relatedId === null &&
    (disposition === null || disposition === "reminder") &&
    (transaction || disposition === "reminder")
  ) {
    const candidates = await findSameEvidence(tx, {
      id: document.id,
      evidenceIssuerKey: issuerKey,
      evidenceNumber,
      evidenceReference,
      amount: total,
      txnDate: date,
    });
    const roots = candidates.filter((candidate) => candidate.evidenceDisposition !== "reminder");
    if (roots.length === 1) {
      const root = roots[0]!;
      const cardRoot = await tx.cardReceipt.count({
        where: { documentId: root.id, status: "submitted" },
      });
      if (!cardRoot && (disposition === "reminder" || (total !== null && root.amount === total))) {
        relatedId = root.id;
        await relateEvidence(
          tx,
          root.id,
          document.id,
          actor,
          disposition !== "reminder" && reading.documentType === "receipt",
        );
      } else disposition = "number_conflict";
    } else if (roots.length > 1) {
      disposition = "number_conflict";
    } else if (disposition === null) {
      reminders.push(
        ...candidates
          .filter((candidate) => candidate.evidenceDisposition === "reminder")
          .map(({ id }) => id),
      );
    }
  }
  const data: Prisma.DocumentUncheckedUpdateInput = {
    evidenceDisposition: disposition,
    evidenceIssuerKey: issuerKey,
    evidenceIssuerName: document.evidenceNumbersEdited
      ? document.evidenceIssuerName
      : (reading.numberIssuerName ?? reading.issuerName ?? null),
    evidenceNumber,
    evidenceReference,
  };
  if (document.status === "inbox") {
    if (disposition === "outgoing")
      data.kind = reading.documentType === "invoice" ? "invoice_out" : "receipt";
    if (disposition === "settlement") data.kind = "statement";
    if (mail?.readAsMessage && transaction && disposition !== "reminder") {
      if (document.kind === "other" && disposition !== "outgoing" && disposition !== "settlement") {
        data.kind = reading.documentType === "receipt" ? "receipt" : "invoice_in";
      }
      if (!document.txnDate && date) data.txnDate = date;
      if (document.amount === null && total !== null) data.amount = total;
      if (!document.partnerId && !document.partnerName && reading.issuerName) {
        const match = matchReadingPartner(
          toStoredReading(reading),
          await loadMatchablePartners(tx),
        );
        if (match) data.partnerId = match.partner.id;
        else data.partnerName = reading.issuerName;
      }
      if (!document.invoiceRegistrationNumber) {
        const number = evidenceRegistrationNumber(reading.registrationNumber);
        if (number) data.invoiceRegistrationNumber = number;
      }
    }
  }
  await tx.document.update({ where: { id: document.id }, data });
  if (mail?.readAsMessage) {
    const needsOriginal =
      disposition !== "non_transaction" &&
      disposition !== "settlement" &&
      (reading.role === "original_link" ||
        (!mail.attachments.length && mail.skippedAttachments > 0));
    await tx.documentEmail.update({
      where: { documentId: document.id },
      data: {
        needsOriginal,
        originalDueDate:
          needsOriginal && reading.originalDueDate ? toDbDate(reading.originalDueDate) : null,
      },
    });
  }
  for (const reminder of reminders) await relateEvidence(tx, document.id, reminder, actor);
  return [
    ...(relatedId ? [relatedId] : []),
    ...reminders,
    ...(mail?.attachments.map(({ documentId }) => documentId) ?? []),
  ];
}

function attachmentKind(type: MailReading["attachments"][number]["type"]) {
  if (type === "receipt") return "receipt" as const;
  if (type === "invoice") return "invoice_in" as const;
  if (type === "supporting") return "contract" as const;
  return "other" as const;
}

/** Persists one combined mail answer without hiding anything unless non-evidence is high confidence. */
async function recordMailAttachmentReadings(
  tx: Tx,
  documentId: string,
  reading: MailReading,
  head: Pick<DocumentExtraction, "version" | "provider" | "model" | "readAt">,
  today: CalendarDate,
  actor: string,
  registries?: DocumentReadingRecord["mailRegistries"],
) {
  // The same file may already exist outside this mail. Serialize classification with posting.
  for (const id of reading.attachments.map(({ fileId }) => fileId).sort()) {
    await tx.$queryRaw`SELECT "id" FROM "document" WHERE "id" = ${id} FOR UPDATE`;
  }
  const mail = await tx.documentEmail.findUniqueOrThrow({
    where: { documentId },
    select: {
      senderDomain: true,
      attachments: {
        where: {
          document: { status: { not: "voided" }, statementSections: null },
        },
        select: {
          documentId: true,
          disposition: true,
          reviewedByUser: true,
          document: {
            select: {
              status: true,
              payableEntryId: true,
              relatedEvidenceId: true,
              txnDate: true,
              amount: true,
              partnerId: true,
              partnerName: true,
              note: true,
              _count: {
                select: {
                  links: true,
                  evidenceFollowUps: true,
                  importBatches: true,
                  expenseClaims: true,
                },
              },
            },
          },
        },
      },
    },
  });
  const available = new Map(mail.attachments.map((row) => [row.documentId, row]));
  const protectedFile = (row: (typeof mail.attachments)[number]) =>
    row.document.status !== "inbox" ||
    row.document.payableEntryId !== null ||
    row.document.relatedEvidenceId !== null ||
    Object.values(row.document._count).some((count) => count > 0);
  const stored = {
    role: reading.role,
    attachments: reading.attachments,
    transactions: reading.transactions.map((transaction) => ({
      ...transaction,
      reading: toStoredReading(transaction.reading),
    })),
  };
  await tx.documentEmail.update({
    where: { documentId },
    data: {
      classification: toAuditJson(stored),
      classifiedAt: new Date(head.readAt),
      bodyTransaction: reading.transactions.some(({ primaryFileId }) => primaryFileId === null),
      bodyTransactionGroup:
        reading.transactions.find(({ primaryFileId }) => primaryFileId === null)?.groupId ?? null,
    },
  });

  const dispositions = new Map<string, "evidence" | "other" | "review">();
  for (const attachment of reading.attachments) {
    const current = available.get(attachment.fileId);
    if (!current) continue;
    const disposition = current.reviewedByUser
      ? current.disposition
      : protectedFile(current)
        ? current.disposition === "evidence" && attachment.type !== "non_transaction"
          ? "evidence"
          : "review"
        : attachment.type === "non_transaction" &&
            (current.document.txnDate !== null ||
              current.document.amount !== null ||
              current.document.partnerId !== null ||
              current.document.partnerName !== null ||
              current.document.note !== null)
          ? "review"
          : attachment.type !== "non_transaction"
            ? "evidence"
            : attachment.confidence === "high"
              ? "other"
              : "review";
    dispositions.set(attachment.fileId, disposition);
    const group = attachment.transactionGroup
      ? reading.transactions.find(({ groupId }) => groupId === attachment.transactionGroup)
      : null;
    await tx.documentEmailAttachment.update({
      where: { emailId_documentId: { emailId: documentId, documentId: attachment.fileId } },
      data: {
        ...(current.reviewedByUser ? {} : { disposition }),
        type: attachment.type,
        confidence: attachment.confidence,
        reason: attachment.reason,
        transactionGroup: attachment.transactionGroup,
        primary: group?.primaryFileId === attachment.fileId,
        paid: group?.paid ?? false,
      },
    });
  }

  for (const transaction of reading.transactions) {
    const primaryId = transaction.primaryFileId;
    if (!primaryId) {
      for (const attachment of reading.attachments) {
        const file = available.get(attachment.fileId);
        if (
          attachment.transactionGroup === transaction.groupId &&
          file &&
          dispositions.get(attachment.fileId) !== "other" &&
          !protectedFile(file)
        )
          await relateEvidence(tx, documentId, attachment.fileId, actor);
      }
      continue;
    }
    const primary = primaryId ? available.get(primaryId) : undefined;
    if (!primaryId || dispositions.get(primaryId) === "other" || !primary || protectedFile(primary))
      continue;
    const groupIds = reading.attachments
      .filter(
        (attachment) =>
          attachment.transactionGroup === transaction.groupId &&
          dispositions.get(attachment.fileId) !== "other" &&
          available.has(attachment.fileId),
      )
      .map(({ fileId }) => fileId);
    const document = await lockProposalDocument(tx, primaryId);
    const groupReading =
      transaction.paid && transaction.reading.documentType === "invoice"
        ? { ...transaction.reading, documentType: "receipt" as const }
        : transaction.reading;
    const issuerKey = evidenceIssuerKey(groupReading, mail.senderDomain);
    if (issuerKey) await lockEvidenceIssuer(tx, issuerKey);
    await recordEvidenceFields(tx, document, groupReading, null, issuerKey, actor);
    const total =
      groupReading.currency === "JPY" && groupReading.totalAmount !== null
        ? groupReading.totalAmount
        : null;
    const duplicates = await findReadingDuplicates(tx, {
      documentId: primaryId,
      txnDate: groupReading.transactionDate,
      amount: total,
      registrationNumber: groupReading.registrationNumber,
      issuerName: groupReading.issuerName,
      excludeIds: [documentId, ...groupIds],
    });
    const date = groupReading.transactionDate ?? today;
    const lookup = registries?.get(transaction.groupId);
    const extraction: DocumentExtraction = {
      ...head,
      status: "proposed",
      reading: toStoredReading(groupReading),
      issues: validateReading(groupReading, {
        today,
        duplicates,
        registry: readingRegistryOf(lookup?.registry ?? null),
        taxCreditApplicable: await taxCreditAppliesOn(tx, date),
      }),
      registry: lookup?.registry ?? null,
      registryError: lookup?.error ?? null,
      error: null,
    };
    const safeFill: Prisma.DocumentUncheckedUpdateInput = { extraction: toAuditJson(extraction) };
    if (document.extraction === null && document.status === "inbox") {
      safeFill.kind =
        transaction.paid && groupReading.documentType === "receipt"
          ? "receipt"
          : attachmentKind(
              reading.attachments.find(({ fileId }) => fileId === primaryId)?.type ?? "supporting",
            );
      if (!document.txnDate && groupReading.transactionDate)
        safeFill.txnDate = toDbDate(groupReading.transactionDate);
      if (document.amount === null && total !== null) safeFill.amount = total;
      if (!document.partnerId && !document.partnerName && groupReading.issuerName)
        safeFill.partnerName = groupReading.issuerName;
    }
    await tx.document.update({ where: { id: primaryId }, data: safeFill });
    await appendAuditLog(tx, {
      actor,
      action: "document.read",
      entity: "document",
      entityId: primaryId,
      after: { ...readingAuditSummary(extraction), mailGroup: transaction.groupId },
    });
    const groupedRoot = await tx.document.findUniqueOrThrow({
      where: { id: primaryId },
      select: { relatedEvidenceId: true },
    });
    const rootId = groupedRoot.relatedEvidenceId ?? primaryId;
    for (const relatedId of groupIds) {
      const related = available.get(relatedId);
      if (relatedId !== primaryId && related && !protectedFile(related))
        await relateEvidence(tx, rootId, relatedId, actor);
    }
  }

  await appendAuditLog(tx, {
    actor,
    action: "document.email_attachment_review",
    entity: "document",
    entityId: documentId,
    after: {
      attachments: reading.attachments.length,
      transactions: reading.transactions.length,
      other: [...dispositions.values()].filter((value) => value === "other").length,
    },
    reason: "メールの添付を分類",
  });
}

/**
 * Stores a reading (20-reader §5.2) in one transaction: the document row is locked (a voided one is
 * refused), a proposal is checked (`validateReading` with the duplicates and the stored lookup),
 * `extraction` is written (no other item), then one usage row per call and `document.read`. When the
 * photo was cancelled during the reading, only the usage rows are written (`DISCARDED_READING`).
 */
export async function recordDocumentReading(
  db: Db,
  input: DocumentReadingRecord,
  options: WriteOptions,
): Promise<DocumentReadingResult> {
  const parsed = parseDocumentExtraction(input.extraction);
  if (!parsed) throw new TypeError("recordDocumentReading: not a version 1 extraction");
  const today = input.today ?? todayInJapan();
  return runInTransaction(db, async (tx) => {
    const reading = readingOf(parsed);
    const mailIdentity = reading
      ? await tx.documentEmail.findUnique({
          where: { documentId: input.documentId },
          select: { senderDomain: true },
        })
      : null;
    const issuerKey = reading
      ? evidenceIssuerKey(reading, mailIdentity?.senderDomain ?? null)
      : null;
    if (issuerKey) await lockEvidenceIssuer(tx, issuerKey);
    const document = await lockProposalDocument(tx, input.documentId);
    if (document.discardedAt) {
      for (const call of input.usage) {
        await recordApiUsage(tx, { ...call, documentId: document.id, actor: options.actor });
      }
      return DISCARDED_READING;
    }
    if (document.status === "voided") throw new SettingsError(VOIDED_IS_NOT_READ);
    if (input.leaseId) {
      const lease = await tx.document.findUnique({
        where: { id: input.documentId },
        select: { readLeaseId: true, readLeaseUntil: true },
      });
      if (
        lease?.readLeaseId !== input.leaseId ||
        !lease.readLeaseUntil ||
        lease.readLeaseUntil.getTime() <= Date.now()
      ) {
        throw new SettingsError("別の読み取りが進行しています");
      }
    }

    let extraction = parsed;
    if (parsed.status === "proposed" && reading) {
      const mail = mailIdentity
        ? await tx.documentEmail.findUnique({
            where: { documentId: document.id },
            select: {
              readAsMessage: true,
              skippedAttachments: true,
              attachments: {
                where: {
                  document: {
                    status: { not: "voided" },
                    statementSections: null,
                  },
                },
                select: { documentId: true },
              },
            },
          })
        : null;
      if (mail && !mail.readAsMessage && !mail.attachments.length) {
        await tx.documentEmail.update({
          where: { documentId: document.id },
          data: { readAsMessage: true },
        });
        mail.readAsMessage = true;
      }
      const attachmentTransactions = Boolean(
        input.mailReading?.transactions.some(({ primaryFileId }) => primaryFileId !== null),
      );
      const bodyTransaction = Boolean(
        input.mailReading?.transactions.some(({ primaryFileId }) => primaryFileId === null),
      );
      if (input.mailReading) {
        await recordMailAttachmentReadings(
          tx,
          document.id,
          input.mailReading,
          {
            version: parsed.version,
            provider: parsed.provider,
            model: parsed.model,
            readAt: parsed.readAt,
          },
          today,
          options.actor,
          input.mailRegistries,
        );
      }
      const effectiveMail =
        input.mailReading && mail
          ? {
              ...mail,
              attachments: await tx.documentEmailAttachment.findMany({
                where: {
                  emailId: document.id,
                  disposition: { not: "other" },
                  document: {
                    status: { not: "voided" },
                    statementSections: null,
                  },
                },
                select: { documentId: true },
              }),
            }
          : mail;
      const skipOriginal = attachmentTransactions && !bodyTransaction;
      const evidenceIds = skipOriginal
        ? (effectiveMail?.attachments.map(({ documentId }) => documentId) ?? [])
        : await recordEvidenceFields(
            tx,
            document,
            reading,
            effectiveMail,
            issuerKey,
            options.actor,
          );
      const bodyGroup = input.mailReading?.transactions.find(
        ({ primaryFileId }) => primaryFileId === null,
      )?.groupId;
      const excludeIds =
        input.mailReading && !skipOriginal
          ? [
              ...evidenceIds.filter(
                (id) => !input.mailReading?.attachments.some(({ fileId }) => fileId === id),
              ),
              ...input.mailReading.attachments
                .filter(
                  ({ transactionGroup }) =>
                    bodyGroup !== undefined && transactionGroup === bodyGroup,
                )
                .map(({ fileId }) => fileId),
            ]
          : evidenceIds;
      const duplicates = await findReadingDuplicates(tx, {
        documentId: document.id,
        txnDate: reading.transactionDate,
        amount: reading.currency === "JPY" ? reading.totalAmount : null,
        registrationNumber: reading.registrationNumber,
        issuerName: reading.issuerName,
        excludeIds,
      });
      const date = reading.transactionDate ?? today;
      const issues = skipOriginal
        ? []
        : validateReading(reading, {
            today,
            duplicates,
            registry: readingRegistryOf(parsed.registry),
            taxCreditApplicable: await taxCreditAppliesOn(tx, date),
          });
      extraction = { ...parsed, issues };
    }

    if (input.releaseMailAttachments) {
      await tx.documentEmail.updateMany({
        where: { documentId: document.id, attachments: { some: {} } },
        data: { readAsMessage: false, needsOriginal: false, originalDueDate: null },
      });
    }
    const saved = await tx.document.update({
      where: { id: document.id },
      data: { extraction: toAuditJson(extraction) },
      select: { evidenceDisposition: true, kind: true },
    });
    for (const call of input.usage) {
      await recordApiUsage(tx, { ...call, documentId: document.id, actor: options.actor });
    }
    const classificationChanged =
      saved.kind !== document.kind || saved.evidenceDisposition !== document.evidenceDisposition;
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "document.read",
      entity: "document",
      entityId: document.id,
      ...(classificationChanged
        ? {
            before: { kind: document.kind, disposition: document.evidenceDisposition },
          }
        : {}),
      after: {
        ...readingAuditSummary(extraction),
        ...(classificationChanged
          ? { kind: saved.kind, disposition: saved.evidenceDisposition }
          : {}),
      },
    });
    return resultOf(extraction);
  });
}

/**
 * 読み取る (20-reader §5.1): the file is read, sent to the provider, checked and looked up at the
 * registry (when there is a lookup and the number is valid) outside any transaction, then stored
 * with `recordDocumentReading`. A `ReaderError` (refusal, truncation, …) is stored as a failed
 * reading with what it cost; any other error is thrown.
 */
export async function performDocumentReading(
  db: Db,
  deps: DocumentReadingDeps,
  input: DocumentReadingInput & { leaseId?: string },
  options: WriteOptions,
): Promise<DocumentReadingResult> {
  const { documentId } = documentReadingSchema.parse(input);
  const today = deps.today ?? todayInJapan();
  const document = await db.document.findUnique({
    where: { id: documentId },
    select: {
      id: true,
      status: true,
      discardedAt: true,
      mime: true,
      storageKey: true,
      sha256: true,
      emailReception: {
        select: {
          readAsMessage: true,
          subject: true,
          previewText: true,
          receivedOn: true,
          attachments: {
            where: {
              document: {
                status: { not: "voided" },
                mime: { in: [...MAIL_READABLE_MIMES] },
                statementSections: null,
              },
            },
            select: {
              document: {
                select: {
                  id: true,
                  originalName: true,
                  mime: true,
                  storageKey: true,
                  byteSize: true,
                },
              },
            },
            orderBy: { documentId: "asc" },
            take: MAIL_READING_MAX_FILES + 1,
          },
        },
      },
    },
  });
  if (!document) throw new SettingsError(NOT_FOUND);
  if (document.discardedAt) return DISCARDED_READING;
  if (document.status === "voided") throw new SettingsError(VOIDED_IS_NOT_READ);
  const mail =
    document.mime === EVIDENCE_MAIL_MIME &&
    document.emailReception &&
    (document.emailReception.readAsMessage || !document.emailReception.attachments.length)
      ? document.emailReception
      : null;
  if (!mail && !isReadableMime(document.mime)) {
    throw new SettingsError(READER_ERROR_MESSAGES.unsupported_mime);
  }

  const { reader } = deps;
  const readerCall = (
    outcome: "ok" | "failed",
    usage: ProviderUsage | null,
    error: string | null,
  ): ApiUsageCall => ({
    service: "reader",
    provider: reader.provider,
    model: reader.model,
    outcome,
    error,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    costNanoUsd: usage ? readingCostNanoUsd(reader, usage) : 0n,
  });
  const head = { version: 1 as const, provider: reader.provider, model: reader.model };

  let bytes: Uint8Array = mail ? new Uint8Array() : await deps.readFile(document.storageKey);
  let mime = document.mime;
  let usage: ProviderUsage | null = null;
  let reading: Reading;
  let mailReading: MailReading | undefined;
  try {
    let email: Parameters<ReaderProvider["read"]>[0]["email"];
    if (mail) {
      const files: { id: string; name: string; bytes: Uint8Array; mime: string }[] = [];
      let size = 0;
      for (const { document: file } of mail.attachments) {
        if (
          !isMailReadableMime(file.mime) ||
          (file.mime.startsWith("image/") && file.byteSize > MAX_IMAGE_BYTES)
        )
          continue;
        if (files.length >= MAIL_READING_MAX_FILES || size + file.byteSize > MAIL_READING_MAX_BYTES)
          throw new ReaderError("too_large", "メールの添付が多いため、添付ごとに読み取ります");
        files.push({
          id: file.id,
          name: file.originalName ?? "添付",
          bytes: await deps.readFile(file.storageKey),
          mime: file.mime,
        });
        size += file.byteSize;
      }
      const sentOn = fromDbDateOrNull(mail.receivedOn);
      const withoutUrls = (value: string) =>
        value.replace(/https?:\/\/[^\s<>"'「」]+/giu, "（リンク）");
      const text = withoutUrls(mail.previewText);
      email = {
        subject: withoutUrls(mail.subject ?? ""),
        text: sentOn ? `送信日: ${sentOn}\n${text}` : text,
        files,
      };
    }
    if (deps.shrinkImage && mime.startsWith("image/") && bytes.byteLength > MAX_IMAGE_BYTES) {
      ({ bytes, mime } = await deps.shrinkImage(bytes));
    }
    const answer = await reader.read({
      bytes,
      mime,
      sha256: document.sha256,
      ...(email ? { email } : {}),
    });
    usage = answer.usage;
    if (email) {
      const combined =
        typeof answer.raw === "object" &&
        answer.raw !== null &&
        "attachments" in answer.raw &&
        "transactions" in answer.raw;
      if (combined) {
        mailReading = parseMailReading(
          answer.raw,
          email.files.map(({ id }) => id),
        );
        const main =
          mailReading.transactions.find(({ primaryFileId }) => primaryFileId === null) ??
          mailReading.transactions.find(({ paid }) => paid) ??
          mailReading.transactions[0] ??
          null;
        reading =
          main?.reading ??
          ({
            expenseCategory: null,
            documentType: "other",
            legible: true,
            issuerName: null,
            registrationNumber: null,
            registrationNumberAsPrinted: null,
            transactionDate: null,
            transactionDateAsPrinted: null,
            currency: "JPY",
            totalAmount: null,
            foreignAmount: null,
            rates: [],
            description: null,
            role: mailReading.role,
          } satisfies Reading);
      } else if (reader.provider === "recorded") {
        // Stored test/development recordings from before the combined schema remain replayable.
        reading = parseReading(answer.raw);
      } else throw new ReaderError("invalid_output");
    } else {
      reading = parseReading(answer.raw);
    }
  } catch (error) {
    if (!(error instanceof ReaderError)) throw error;
    // A malformed answer was still billed: its usage is the provider's answer's.
    const billed = error.usage ?? usage;
    const extraction: DocumentExtraction = {
      ...head,
      status: "failed",
      readAt: new Date().toISOString(),
      reading: null,
      issues: [],
      registry: null,
      registryError: null,
      error: error.message,
    };
    const recorded = await recordDocumentReading(
      db,
      {
        documentId,
        leaseId: input.leaseId,
        extraction,
        usage: [readerCall("failed", billed, error.message)],
        releaseMailAttachments: Boolean(
          mail?.attachments.length && (error.code === "too_large" || error.code === "truncated"),
        ),
        today,
      },
      options,
    );
    return { ...recorded, failure: { code: error.code, httpStatus: error.httpStatus } };
  }
  const readAt = new Date();
  const calls: ApiUsageCall[] = [readerCall("ok", usage, null)];

  let registry: StoredRegistry | null = null;
  let registryError: string | null = null;
  const groupRegistries = new Map<
    string,
    { registry: StoredRegistry | null; error: string | null }
  >();
  const readings = mailReading?.transactions.map(({ reading: groupReading }) => groupReading) ?? [
    reading,
  ];
  const numbers = [
    ...new Set(
      readings.flatMap(({ registrationNumber }) =>
        registrationNumber && isValidInvoiceRegistrationNumber(registrationNumber)
          ? [registrationNumber]
          : [],
      ),
    ),
  ];
  if (deps.registry && numbers.length) {
    const lookedUp = await lookupRegistrations(deps.registry, numbers);
    const errors = lookupErrors(lookedUp);
    const at = new Date();
    const resultFor = (value: Reading) => {
      const number = value.registrationNumber;
      if (!number || !numbers.includes(number)) return { registry: null, error: null };
      const registration = lookedUp.registrations.get(number);
      return registration === undefined
        ? { registry: null, error: errors[0] ?? REGISTRY_LOOKUP_FAILED }
        : {
            registry: toStoredRegistry(number, registration, value.transactionDate ?? today, at),
            error: null,
          };
    };
    const main = resultFor(reading);
    registry = main.registry;
    registryError = main.error;
    for (const group of mailReading?.transactions ?? [])
      groupRegistries.set(group.groupId, resultFor(group.reading));
    calls.push({
      service: "registry",
      provider: lookupProvider(deps.registry),
      outcome:
        errors.length || [...groupRegistries.values()].some(({ error }) => error) || registryError
          ? "failed"
          : "ok",
      error: errors[0] ?? registryError,
      requestCount: lookedUp.requestCount,
      itemCount: numbers.length,
    });
  }

  const extraction: DocumentExtraction = {
    ...head,
    status: "proposed",
    readAt: readAt.toISOString(),
    reading: toStoredReading(reading),
    issues: [],
    registry,
    registryError,
    error: null,
  };
  return recordDocumentReading(
    db,
    {
      documentId,
      leaseId: input.leaseId,
      extraction,
      usage: calls,
      ...(mailReading ? { mailReading, mailRegistries: groupRegistries } : {}),
      today,
    },
    options,
  );
}

function notSelectable(field: ReadingProposalField, row: ProposalRow | undefined): SettingsError {
  const label = READING_PROPOSAL_FIELD_LABELS[field];
  if (!row || row.proposed === null) {
    return new SettingsError(`${label}の提案はありません。画面を読み込み直してください`, {
      field,
    });
  }
  if (row.same) {
    return new SettingsError(`${label}は提案と同じ値です。画面を読み込み直してください`, {
      field,
    });
  }
  return new SettingsError(
    `${label}の提案は読み違いの可能性があるため保存できません。証憑を見て、項目の変更で入れてください`,
    { field },
  );
}

/**
 * 提案を保存 (20-reader §5.4): in one transaction the proposal is rebuilt from the stored reading
 * (the client sends only which items), each chosen item must be selectable, and the values are
 * saved with `updateDocument` (`document.update`). A voided document is refused.
 */
export async function applyDocumentReading(
  db: Db,
  input: DocumentReadingApplyInput,
  options: WriteOptions,
): Promise<DocumentDetail> {
  const data = documentReadingApplySchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const document = await lockProposalDocument(tx, data.documentId);
    if (document.status === "voided") throw new SettingsError(VOIDED_IS_FIXED);
    const proposal = await proposalOf(tx, document);
    if (!proposal || proposal.status === "failed") throw new SettingsError(NO_PROPOSAL);

    const patch: DocumentUpdateInput = { id: document.id };
    for (const field of data.fields) {
      const row = proposal.rows.find((candidate) => candidate.field === field);
      if (!row || !row.selectable || row.proposed === null) throw notSelectable(field, row);
      const value = row.proposed;
      switch (field) {
        case "kind":
          patch.kind = value;
          break;
        case "txnDate":
          patch.txnDate = value;
          break;
        case "amount":
          patch.amount = BigInt(value);
          break;
        case "partner":
          if (row.partnerMatch === null) patch.partnerName = value;
          else patch.partnerId = value;
          break;
        case "invoiceRegistrationNumber":
          patch.invoiceRegistrationNumber = value;
          break;
        case "note":
          patch.note = value;
          break;
      }
    }
    return updateDocument(tx, patch, options);
  });
}
