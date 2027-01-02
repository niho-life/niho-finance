import { stableJson, isRecord } from "./stable-json";
export { stableJson } from "./stable-json";
import { requireStatements, cancelStatementDeposit } from "./book-statements";
/**
 * 請求 (18-invoicing): 見積書・納品書・請求書. A draft is saved with its totals per tax rate (one
 * rounding per rate, 18 §3); issuing gives the number under a per-type advisory lock, copies the
 * issuer and the recipient, and for an invoice posts 売掛金 / 売上 through
 * `postJournalEntryInTransaction`; a payment posts 口座 / 売掛金 (with the transfer fee); cancelling a
 * payment and voiding a document reverse the entries (nothing posted is rewritten, 02 §1).
 *
 * Every write runs in one transaction (`runInTransaction`) that first locks the document's row and
 * then checks its state, and appends to the audit log (`invoice.*`). Lock order: the document's row →
 * the number's advisory lock → the statement line's row → the fiscal year's row (taken by
 * `lockFiscalYearOn` and `postJournalEntryInTransaction`).
 */
import { queueChatEvent } from "./chat";
import { rememberPayerName, statementPayerName } from "./partner-payer-names";
import { createHash } from "node:crypto";
import {
  buildInvoiceIssueEntry,
  advanceBalance,
  advanceLimit,
  advanceStart,
  buildAdvanceReceipt,
  buildAdvanceSettlement,
  buildInvoicePaymentEntry,
  buildAdvanceInvoicePayment,
  invoicePaymentStart,
  invoiceDefaults,
  SALES_ACCOUNT_CODE,
  CONTRACT_REVENUE_ACCOUNT_CODE,
  CONTRACT_SEGMENT_CODE,
  CORPORATE_SEGMENT_CODE,
  computeInvoiceTotals,
  displayDate,
  draftInvoiceNumber,
  formatInvoiceNumber,
  formatQuantity,
  formatYen,
  INVOICE_CONVERSIONS,
  isSupplierDocument,
  CUSTOMER_DOCUMENT_TYPES,
  INVOICE_DOC_TYPE_LABELS,
  invoiceBalance,
  invoiceCardAmount,
  invoiceChecklist,
  invoiceNumberPrefix,
  invoiceRateLabel,
  isInvoiceOverdue,
  isLocked,
  invoiceMonthLabel,
  isQualifiedInvoice,
  isRecurringMonth,
  LedgerValidationError,
  nextInvoiceSequence,
  overdueDays,
  partnerHonorific,
  parseQuantity,
  parseUnitPrice,
  parseYenInput,
  defaultDueDate,
  type UnitPrice,
  type InvoiceRounding,
  type OrderQuantity,
  type PaymentTerms,
  REDUCED_TAX_CATEGORY_CODES,
  SALES_TAX_CATEGORY_CODES,
  type AccountingMethod,
  type CalendarDate,
  type ConsumptionTaxMethod,
  type FiscalYearStatus,
  type InvoiceChecklist,
  type InvoiceDocType,
  type InvoiceLineAmountInput,
  type InvoiceRateTotal,
  type InvoiceStatus,
  type InvoiceTotals,
  type JournalEntryInput,
  type LedgerError,
  type LedgerErrorCode,
  type Money,
  type PartnerKind,
  type RecurringMonth,
  type SalesTaxCategoryCode,
  type TaxRateRule,
  type WalletKind,
  takeOrderLines,
} from "@niho-finance/ledger";
import {
  allocateInvoiceAmount,
  assertInvoiceBillingCapacity,
  billedSources,
  type BillingAmounts,
  billingQuotes,
  billingSourceFamily,
  loadBillingCapacity,
} from "./invoice-billing";
import { Prisma, type Account, type FiscalYear, type Invoice, type Partner } from "./prisma";
import type { InvoiceItemValues } from "./schemas/invoicing";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import {
  assertApprovalIssuePeriod,
  assertInvoiceApprovalEditable,
  assertInvoiceApprovalForIssue,
} from "./document-approval-guards";
import { assertNoDocumentMailSchedule } from "./document-mail-schedules";
import { listDocumentPresets } from "./document-presets";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { linkDocument } from "./documents";
import {
  loadSimpleEntryContext,
  loadTaxRules,
  lockFiscalYearOn,
  voidJournalEntryWithOpenDate,
} from "./entries";
import { isUniqueViolation, SettingsError } from "./errors";
import { newId } from "./ids";
import { postJournalEntryInTransaction, type ActorOptions } from "./journal";
import {
  advanceApplicationSchema,
  advanceRefundSchema,
  cancelInvoicePaymentSchema,
  invoiceDraftSchema,
  invoicePaymentMethodsSchema,
  invoiceDraftUpdateSchema,
  invoicePaymentSchema,
  invoiceSendSchema,
  invoiceSettingsSchema,
  invoiceVoidSchema,
  type CancelInvoicePaymentInput,
  type InvoiceBankAccount,
  type InvoiceDraftInput,
  type InvoiceDraftUpdateInput,
  type InvoicePaymentInput,
  type InvoicesFilter,
  type InvoiceSendInput,
  type InvoiceSettingsInput,
  type InvoiceStatusFilter,
  type InvoiceVoidInput,
  type ParsedInvoiceDraft,
  type ParsedInvoiceDocumentLine,
} from "./schemas/invoicing";
export { updateInvoiceBuildingName } from "./invoice-building";
import { billingSettingsSchema, type BillingSettingsInput } from "./schemas/payables";
import {
  afterInvoiceChange,
  cardAmountOf,
  cardInvoiceId,
  initializeInvoiceCardLink,
  markCardPaid,
  needsInvoiceCardLink,
  CARD_LINK_ERROR,
} from "./invoice-card-links";
import {
  cardAmountProblem,
  invoicePaymentSettings,
  formPaymentMethods,
  resolveInvoicePaymentMethods,
} from "./invoice-payment-settings";
import { requireCompanyRow } from "./settings-read";
import { features } from "./features";
import type { OrderConnection } from "./features/types";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Rows of the list per page (18 §7). */
export const INVOICE_PAGE_SIZE = 50;
/** The list reads at most this many matching rows, then sorts and pages them in the application. */
export const INVOICE_LIST_LIMIT = 1_000;
/** Statement lines read for the deposit candidates, and how many are offered (18 §9.4). */
const CANDIDATE_SCAN = 200;
const CANDIDATE_LIMIT = 20;
const INVOICE_PAYMENT_METHODS = ["bank_transfer", "direct_debit", "card", "cash"] as const;

function invoicePaymentMethod(
  value: string | null,
): (typeof INVOICE_PAYMENT_METHODS)[number] | null {
  return INVOICE_PAYMENT_METHODS.find((method) => method === value) ?? null;
}

/**
 * Transaction-scoped advisory lock keys of the numbering, one per type (18 §2). Apart from the
 * settings locks of `transaction.ts` (7_301_xxx).
 */
const NUMBER_LOCK_KEYS: Readonly<Record<InvoiceDocType, number>> = {
  quote: 7_316_001,
  delivery: 7_316_002,
  invoice: 7_316_003,
  purchase_order: 7_316_005,
  payment_notice: 7_316_006,
};

/** The states after the issue that keep the number in force (a conversion source must be one). */
const ISSUED_STATUSES: readonly InvoiceStatus[] = ["issued", "sent", "paid"];

const NOT_FOUND = "書類が見つかりません。画面を読み込み直してください";
const DISCARD_REASON = "下書きを破棄";
const ISSUED_NOT_EDITABLE = "発行済みのため編集できません。直すには無効にして複製します";
const VOID_NOT_EDITABLE = "無効の書類は編集できません。複製して新しい下書きを作ります";
const QUOTE_REVISION_BLOCKED = "元の見積書が無効になったため、修正版は発行できません";

/** Ledger errors about the date of the entry (the issue date, the payment date). */
const DATE_CODES: ReadonlySet<LedgerErrorCode> = new Set([
  "INVALID_DATE",
  "OUT_OF_FISCAL_YEAR",
  "PERIOD_LOCKED",
  "FISCAL_YEAR_CLOSED",
  "FISCAL_YEAR_CLOSING",
]);

/** Ledger errors about the account of a line. */
const ACCOUNT_CODES: ReadonlySet<LedgerErrorCode> = new Set([
  "UNKNOWN_ACCOUNT",
  "ACCOUNT_INACTIVE",
  "ACCOUNT_NOT_ALLOWED",
  "UNKNOWN_SUB_ACCOUNT",
  "SUB_ACCOUNT_MISMATCH",
]);

// ---------------------------------------------------------------------------
// Stored JSON (18 §3.3): amounts are decimal strings, never floating point
// ---------------------------------------------------------------------------

/** An amount-bearing line as stored in `lines`. Older rows have no `kind` key. */
export interface StoredInvoiceAmountLine {
  orderLineId?: string;
  kind: "amount";
  date: CalendarDate | null;
  name: string;
  /** `formatQuantity`: `"1.5"`. */
  quantity: string;
  unit: string | null;
  unitPrice: string;
  taxCategoryCode: string;
  amount: string;
}

/** A print-only line. It has no quantity, price, tax or amount. */
export interface StoredInvoiceTextLine {
  kind: "text";
  date: CalendarDate | null;
  name: string;
}

export type StoredInvoiceLine = StoredInvoiceAmountLine | StoredInvoiceTextLine;

/** One tax category of `subtotalByRate`; its tax is in `taxByRate`. */
export interface StoredRateTotal {
  ratePercent: number;
  reduced: boolean;
  taxable: boolean;
  lineCount: number;
  subtotal: string;
  amountExclusive: string;
  amountInclusive: string;
}

/** A payment in `payments` (18 §5.2). A cancelled one stays with its reversal. */
export interface StoredInvoicePayment {
  kind?: "advance" | "refund";
  printed?: boolean;
  advanceInvoiceId?: string;
  advanceNumber?: string;
  memo?: string | null;
  id: string;
  paidOn: CalendarDate;
  walletId?: string;
  walletTransactionId?: string | null;
  /** 入金額 */
  amount: string;
  /** 振込手数料 */
  fee: string;
  journalEntryId: string;
  applicationEntryId?: string;
  applicationReversalEntryId?: string;
  /** ISO timestamp. */
  createdAt: string;
  createdBy: string;
  cancelledAt: string | null;
  cancelReason: string | null;
  reversalEntryId: string | null;
}

/** 発行者 as copied on issue (`issuerSnapshot`): later settings changes never reach the document. */
export interface InvoiceIssuerSnapshot {
  name: string;
  address: string | null;
  /** Older issued documents lack this key. */
  buildingName?: string | null;
  /** PNG data URI. Absent on documents issued without a registered seal. */
  sealImage?: string;
  logoImage?: string;
  representative: string | null;
  contactName?: string | null;
  /** Only on a 適格請求書; `null` on a 区分記載請求書. */
  invoiceRegistrationNumber: string | null;
  /** Only on a 適格請求書. */
  invoiceRegisteredOn: CalendarDate | null;
  qualified: boolean;
  /** 振込先 of an invoice; `null` for quotes and delivery notes, or when none is set. */
  bankAccount: InvoiceBankAccount | null;
}

/** 宛名 as copied on issue (`recipientSnapshot`). */
export interface InvoiceRecipientSnapshot {
  name: string;
  address: string | null;
  contactName: string | null;
  honorific?: "company" | "individual" | "none";
}

/** Internal (recurring invoices and receipts): the JSON of a column. */
export function json(value: unknown): Prisma.InputJsonValue {
  return toAuditJson(value);
}

export function readLines(value: Prisma.JsonValue): StoredInvoiceLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): StoredInvoiceLine[] => {
    if (!isRecord(item) || typeof item.name !== "string") return [];
    if (item.kind === "text") {
      return [
        {
          kind: "text",
          date: typeof item.date === "string" ? (item.date as CalendarDate) : null,
          name: item.name,
        },
      ];
    }
    return [
      {
        ...(item as unknown as Omit<StoredInvoiceAmountLine, "kind">),
        kind: "amount",
      },
    ];
  });
}

export function readPayments(value: Prisma.JsonValue | null): StoredInvoicePayment[] {
  return Array.isArray(value) ? (value as unknown as StoredInvoicePayment[]) : [];
}

export function readIssuerSnapshot(value: Prisma.JsonValue | null): InvoiceIssuerSnapshot | null {
  return isRecord(value) ? (value as unknown as InvoiceIssuerSnapshot) : null;
}

function sealImageHash(sealImage: string | null): string | null {
  if (!sealImage) return null;
  const base64 = sealImage.slice("data:image/png;base64,".length);
  return createHash("sha256").update(base64, "base64").digest("hex");
}

export function issuerAuditSnapshot({ sealImage, logoImage, ...issuer }: InvoiceIssuerSnapshot) {
  return {
    ...issuer,
    ...(sealImage ? { sealImageSha256: sealImageHash(sealImage) } : {}),
    ...(logoImage ? { logoImageSha256: sealImageHash(logoImage) } : {}),
  };
}

export function readRecipientSnapshot(
  value: Prisma.JsonValue | null,
): InvoiceRecipientSnapshot | null {
  if (!isRecord(value)) return null;
  const honorific = value.honorific;
  return {
    ...(value as unknown as InvoiceRecipientSnapshot),
    contactName: typeof value.contactName === "string" ? value.contactName : null,
    honorific:
      honorific === "individual" || honorific === "none" || honorific === "company"
        ? honorific
        : "company",
  };
}

/** The stored 振込先 (`Company.bankAccountForInvoice`), normalized; `null` when none. */
export function readBankAccount(value: Prisma.JsonValue | null): InvoiceBankAccount | null {
  if (!isRecord(value)) return null;
  const parsed = invoiceSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function paymentAmounts(payment: StoredInvoicePayment) {
  return {
    kind: payment.kind,
    amount: BigInt(payment.amount),
    fee: BigInt(payment.fee),
    cancelled: payment.cancelledAt !== null,
  };
}

/** 残高 of an invoice; `null` for quotes and delivery notes (18 §1). */
export function balanceOf(row: Pick<Invoice, "docType" | "total" | "payments">): Money | null {
  if (row.docType !== "invoice") return null;
  return invoiceBalance(
    row.total,
    readPayments(row.payments)
      .filter((p) => p.kind !== "refund")
      .map(paymentAmounts),
  );
}

const SALES_ORDER = new Map<string, number>(
  SALES_TAX_CATEGORY_CODES.map((code, index) => [code, index]),
);

/** The rows per tax category as stored (never recomputed: 18 §3.3), in the order of the totals. */
export function storedRates(row: Pick<Invoice, "subtotalByRate" | "taxByRate">): InvoiceRateRow[] {
  const subtotals = isRecord(row.subtotalByRate)
    ? (row.subtotalByRate as unknown as Record<string, StoredRateTotal>)
    : {};
  const taxes = isRecord(row.taxByRate) ? (row.taxByRate as unknown as Record<string, string>) : {};
  return Object.keys(subtotals)
    .sort((a, b) => (SALES_ORDER.get(a) ?? 99) - (SALES_ORDER.get(b) ?? 99))
    .flatMap((code) => {
      const stored = subtotals[code];
      if (!stored) return [];
      const rate: InvoiceRateTotal = {
        taxCategoryCode: code as SalesTaxCategoryCode,
        ratePercent: stored.ratePercent,
        reduced: stored.reduced,
        taxable: stored.taxable,
        lineCount: stored.lineCount,
        subtotal: BigInt(stored.subtotal),
        amountExclusive: BigInt(stored.amountExclusive),
        taxAmount: BigInt(taxes[code] ?? "0"),
        amountInclusive: BigInt(stored.amountInclusive),
      };
      return [{ ...rate, label: invoiceRateLabel(rate) }];
    });
}

/** The stored totals in the shape the checklist reads. */
function storedTotals(row: Invoice): InvoiceTotals {
  const rates = storedRates(row);
  let amountExclusive = 0n;
  let taxTotal = 0n;
  for (const rate of rates) {
    amountExclusive += rate.amountExclusive;
    taxTotal += rate.taxAmount;
  }
  return {
    pricesIncludeTax: row.pricesIncludeTax,
    lineAmounts: readLines(row.lines)
      .filter((line): line is StoredInvoiceAmountLine => line.kind === "amount")
      .map((line) => BigInt(line.amount)),
    rates,
    amountExclusive,
    taxTotal,
    total: row.total,
  };
}

/** A line with its quantity in hundredths, as the totals take it. */
interface DraftLine {
  orderLineId?: string;
  kind: "amount";
  date: CalendarDate | null;
  name: string;
  quantity: bigint;
  unit: string | null;
  unitPrice: UnitPrice;
  taxCategoryCode: string;
}

interface DraftTextLine {
  kind: "text";
  date: CalendarDate | null;
  name: string;
}

type DraftDocumentLine = DraftLine | DraftTextLine;

function fromStoredLine(line: StoredInvoiceAmountLine): DraftLine {
  return {
    kind: "amount",
    orderLineId: line.orderLineId,
    date: line.date,
    name: line.name,
    quantity: parseQuantity(line.quantity) ?? 0n,
    unit: line.unit,
    unitPrice: parseUnitPrice(line.unitPrice)!,
    taxCategoryCode: line.taxCategoryCode,
  };
}

function amountInputs(lines: readonly DraftLine[]): InvoiceLineAmountInput[] {
  return lines.map((line) => ({
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    taxCategoryCode: line.taxCategoryCode,
  }));
}

/** The columns of the body that hold the lines and their totals (18 §3.3). */
function totalsColumns(lines: readonly DraftDocumentLine[], totals: InvoiceTotals) {
  let amountIndex = 0;
  const stored: StoredInvoiceLine[] = lines.map((line) => {
    if (line.kind === "text") {
      return { kind: "text", date: line.date, name: line.name };
    }
    const index = amountIndex;
    amountIndex += 1;
    return {
      kind: "amount",
      date: line.date,
      name: line.name,
      quantity: formatQuantity(line.quantity),
      ...(line.orderLineId && { orderLineId: line.orderLineId }),
      unit: line.unit,
      unitPrice: line.unitPrice.toString(),
      taxCategoryCode: line.taxCategoryCode,
      amount: (totals.lineAmounts[index] ?? 0n).toString(),
    };
  });
  const subtotalByRate: Record<string, StoredRateTotal> = {};
  const taxByRate: Record<string, string> = {};
  for (const rate of totals.rates) {
    subtotalByRate[rate.taxCategoryCode] = {
      ratePercent: rate.ratePercent,
      reduced: rate.reduced,
      taxable: rate.taxable,
      lineCount: rate.lineCount,
      subtotal: rate.subtotal.toString(),
      amountExclusive: rate.amountExclusive.toString(),
      amountInclusive: rate.amountInclusive.toString(),
    };
    taxByRate[rate.taxCategoryCode] = rate.taxAmount.toString();
  }
  return {
    lines: json(stored),
    subtotalByRate: json(subtotalByRate),
    taxByRate: json(taxByRate),
    total: totals.total,
  };
}

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

/** A document as a link target: its type and number (`invoiceNumberLabel` shows a draft's). */
import type {
  InvoiceRef,
  InvoiceListRow,
  InvoiceRecurringRef,
  InvoiceReceiptRef,
} from "./invoice-types";
export type {
  InvoiceRef,
  InvoiceListRow,
  InvoiceRecurringRef,
  InvoiceReceiptRef,
} from "./invoice-types";
/** What the writes return. */
export interface InvoiceRecord extends InvoiceRef {
  advance: boolean;
  revenueDate: CalendarDate | null;
  invoiceRounding: InvoiceRounding;
  remembered?: string | null;
  partnerId: string;
  issueDate: CalendarDate;
  dueDate: CalendarDate | null;
  total: Money;
  /** 残高 (請求書 only). */
  balance: Money | null;
  journalEntryId: string | null;
  issuedAt: Date | null;
  sentAt: Date | null;
  voidedAt: Date | null;
  updatedAt: Date;
}

function toRecord(row: Invoice): InvoiceRecord {
  return {
    id: row.id,
    docType: row.docType,
    advance: row.advance,
    number: row.number,
    status: row.status,
    partnerId: row.partnerId,
    revenueDate: fromDbDateOrNull(row.revenueDate),
    invoiceRounding: row.invoiceRounding,
    issueDate: fromDbDate(row.issueDate),
    dueDate: fromDbDateOrNull(row.dueDate),
    total: row.total,
    balance: balanceOf(row),
    journalEntryId: row.journalEntryId,
    issuedAt: row.issuedAt,
    sentAt: row.sentAt,
    voidedAt: row.voidedAt,
    updatedAt: row.updatedAt,
  };
}

const refSelect = { id: true, docType: true, number: true, status: true } as const;

/** A related document counts unless it is a discarded draft (void without ever being issued). */
const RELATED_IN_FORCE = { NOT: { status: "void", issuedAt: null } } as const;
const QUOTE_REVISION_DRAFT = { docType: "quote", status: "draft" } as const;

export function canReviseQuote({
  docType,
  status,
}: Pick<InvoiceRef, "docType" | "status">): boolean {
  return docType === "quote" && (status === "issued" || status === "sent");
}

function overdueOf(
  row: Pick<Invoice, "docType" | "status" | "dueDate">,
  today: CalendarDate,
): { overdue: boolean; overdueDays: number } {
  const dueDate = fromDbDateOrNull(row.dueDate);
  const overdue = isInvoiceOverdue({ docType: row.docType, status: row.status, dueDate }, today);
  return { overdue, overdueDays: overdue && dueDate ? overdueDays(dueDate, today) : 0 };
}

// ---------------------------------------------------------------------------
// Locks and shared checks
// ---------------------------------------------------------------------------

/** Locks the document's row until the transaction ends, then reads it. */
export async function lockInvoice(tx: Tx, id: string): Promise<Invoice> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "invoice" WHERE "id" = ${id} FOR UPDATE`;
  if (locked.length === 0) throw new SettingsError(NOT_FOUND);
  return tx.invoice.findUniqueOrThrow({ where: { id } });
}

/** Serializes the numbering of one type (18 §2): the next number is read under this lock. */
async function lockNumbering(tx: Tx, docType: InvoiceDocType): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(${NUMBER_LOCK_KEYS[docType]}::bigint)::text AS "locked"`;
}

/** Locks a statement line (`wallet_transaction`) and reads it; `null` when there is none. */
async function lockWalletTransaction(tx: Tx, id: string) {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "wallet_transaction" WHERE "id" = ${id} FOR UPDATE`;
  if (locked.length === 0) return null;
  return tx.walletTransaction.findUnique({ where: { cancelledAt: null, id } });
}

/** The next number of the type in the fiscal year (issued and void numbers count: no gaps). */
async function nextNumber(
  db: Db,
  docType: InvoiceDocType,
  fiscalYear: FiscalYear,
): Promise<string> {
  const startDate = fromDbDate(fiscalYear.startDate);
  const prefix = invoiceNumberPrefix(docType, startDate);
  const given = await db.invoice.findMany({
    where: { docType, number: { startsWith: prefix }, status: { not: "draft" } },
    select: { number: true },
  });
  return formatInvoiceNumber(
    docType,
    startDate,
    nextInvoiceSequence(
      given.map((row) => row.number),
      prefix,
    ),
  );
}

/** The fiscal year containing `date` when there is exactly one (read, not locked). */
export async function fiscalYearOn(db: Db, date: CalendarDate): Promise<FiscalYear | null> {
  const day = toDbDate(date);
  const years = await db.fiscalYear.findMany({
    where: { startDate: { lte: day }, endDate: { gte: day } },
  });
  const [only] = years;
  return only && years.length === 1 ? only : null;
}

export function noFiscalYearMessage(date: CalendarDate): string {
  return `${displayDate(date)} を含む会計期間がありません。会計期間の中の日付にするか、設定 › 会計期間 で期を作ってください`;
}

/** Re-throws the ledger's errors with the form field each belongs to. */
function withLedgerFields(
  error: LedgerValidationError,
  fieldOf: (item: LedgerError) => string | undefined,
): LedgerValidationError {
  return new LedgerValidationError(
    error.errors.map((item) => {
      const field = fieldOf(item);
      return field ? { ...item, field } : item;
    }),
  );
}

/** The fiscal year containing the date, locked; its errors name `field`. */
async function lockFiscalYearFor(tx: Tx, date: CalendarDate, field: string): Promise<FiscalYear> {
  try {
    return await lockFiscalYearOn(tx, date);
  } catch (error) {
    if (error instanceof LedgerValidationError) throw withLedgerFields(error, () => field);
    throw error;
  }
}

export interface BillingSettings {
  billingClosingDay: number;
  billingDueMonths: number;
  billingDueDay: number;
  invoiceRounding: InvoiceRounding;
}
const billingSelect = {
  billingClosingDay: true,
  billingDueMonths: true,
  billingDueDay: true,
  invoiceRounding: true,
} as const;
export async function loadBillingSettings(db: Db): Promise<BillingSettings> {
  return (
    (await db.company.findFirst({ orderBy: { createdAt: "asc" }, select: billingSelect })) ?? {
      billingClosingDay: 31,
      billingDueMonths: 1,
      billingDueDay: 31,
      invoiceRounding: "truncate",
    }
  );
}

export function billingTerms(
  partner: Pick<Partner, "billingClosingDay" | "billingDueMonths" | "billingDueDay">,
  company?: BillingSettings,
): PaymentTerms | null {
  const values = partner.billingClosingDay === null ? company : partner;
  if (
    !values ||
    values.billingClosingDay === null ||
    values.billingDueMonths === null ||
    values.billingDueDay === null
  )
    return null;
  return {
    closingDay: values.billingClosingDay,
    dueMonths: values.billingDueMonths,
    dueDay: values.billingDueDay,
  };
}

export async function updateBillingSettings(
  db: Db,
  input: BillingSettingsInput,
  options: ActorOptions,
) {
  const data = billingSettingsSchema.parse(input);
  if (
    data.billingClosingDay === null ||
    data.billingDueMonths === null ||
    data.billingDueDay === null ||
    data.invoiceRounding === null
  ) {
    throw new SettingsError("請求の支払条件と端数処理を入力してください");
  }
  const settings: BillingSettings = {
    billingClosingDay: data.billingClosingDay,
    billingDueMonths: data.billingDueMonths,
    billingDueDay: data.billingDueDay,
    invoiceRounding: data.invoiceRounding,
  };
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await requireCompanyRow(tx);
    const before = await loadBillingSettings(tx);
    if (stableJson(before) === stableJson(data)) return;
    await tx.company.update({
      where: { id: company.id },
      data: settings,
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.update",
      entity: "company",
      entityId: company.id,
      before,
      after: data,
    });
  });
}

interface CompanyIssuer extends InvoiceIssuerInfo {
  bankAccount: InvoiceBankAccount | null;
}

async function loadIssuer(db: Db): Promise<CompanyIssuer | null> {
  const company = await db.company.findFirst({ orderBy: { createdAt: "asc" } });
  if (!company) return null;
  return {
    name: company.name,
    address: company.address,
    buildingName: company.invoiceBuildingName,
    sealImage: company.invoiceSealImage ?? undefined,
    logoImage: company.invoiceLogoImage ?? undefined,
    representative: company.representative,
    invoiceRegistrationNumber: company.invoiceRegistrationNumber,
    invoiceRegisteredOn: fromDbDateOrNull(company.invoiceRegisteredOn),
    bankAccount: readBankAccount(company.bankAccountForInvoice),
  };
}

// ---------------------------------------------------------------------------
// Reads: the list (18 §7)
// ---------------------------------------------------------------------------

/** The filters of the list; left out = the defaults (請求書, 未完了). */
export type InvoiceListFilters = Partial<Omit<InvoicesFilter, "page">>;

export interface InvoicePage {
  rows: InvoiceListRow[];
  /** Matching rows read (at most `INVOICE_LIST_LIMIT`). */
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  /** More rows matched than were read: the screen asks to narrow the filters. */
  truncated: boolean;
}

const STATUS_FILTERS: Readonly<Record<InvoiceStatusFilter, readonly InvoiceStatus[] | null>> = {
  active: ["draft", "issued", "sent", "paid"],
  open: ["draft", "issued", "sent"],
  draft: ["draft"],
  issued: ["issued", "sent"],
  unsent: ["issued"],
  sent: ["issued", "sent", "paid"],
  paid: ["paid"],
  void: ["void"],
  all: null,
};

export function invoicesWhere(filters: InvoiceListFilters): Prisma.InvoiceWhereInput {
  const and: Prisma.InvoiceWhereInput[] = [];
  const type = filters.type ?? "invoice";
  if (type !== "all") and.push({ docType: type });
  const statuses = STATUS_FILTERS[filters.status ?? "open"];
  if (statuses) and.push({ status: { in: [...statuses] } });
  if (filters.status === "unsent") {
    and.push({
      sentAt: null,
      OR: [
        { NOT: { paymentMethods: { has: "card" } } },
        { cardLink: { is: { url: { not: null } } } },
        { cardLink: { is: { skippedAt: { not: null } } } },
      ],
    });
  }
  if (filters.status === "sent") and.push({ sentAt: { not: null } });
  if (filters.partner) and.push({ partnerId: filters.partner });
  if (filters.q) {
    and.push({
      OR: [
        // A draft's placeholder number is not a number: only issued ones are searched.
        { issuedAt: { not: null }, number: { contains: filters.q, mode: "insensitive" } },
        { title: { contains: filters.q, mode: "insensitive" } },
      ],
    });
  }
  return { AND: and };
}

/** The receipt in force (at most one: the partial unique index). */
const receiptInForce = {
  where: { voidedAt: null },
  take: 1,
  select: { id: true, number: true, issueDate: true, pdfDocumentId: true },
} as const;

const listInclude = {
  cardLink: { select: { url: true, skippedAt: true } },
  partner: { select: { name: true } },
  convertedTo: {
    where: { ...RELATED_IN_FORCE, docType: { not: "quote" } },
    orderBy: { createdAt: "asc" },
    take: 1,
    select: refSelect,
  },
  recurringInvoice: { select: { id: true, name: true } },
  receipts: receiptInForce,
} as const;

function recurringRefOf(row: {
  recurringMonth: string | null;
  recurringInvoice: { id: string; name: string } | null;
}): InvoiceRecurringRef | null {
  const month = row.recurringMonth;
  if (!row.recurringInvoice || !isRecurringMonth(month)) return null;
  return { ...row.recurringInvoice, month, monthLabel: invoiceMonthLabel(month) };
}

function receiptRefOf(
  receipts: readonly {
    id: string;
    number: string;
    issueDate: Date;
    pdfDocumentId: string | null;
  }[],
): InvoiceReceiptRef | null {
  const [receipt] = receipts;
  return receipt ? { ...receipt, issueDate: fromDbDate(receipt.issueDate) } : null;
}

type ListInvoiceRow = Prisma.InvoiceGetPayload<{ include: typeof listInclude }>;

function toListRow(row: ListInvoiceRow, today: CalendarDate): InvoiceListRow {
  const recipient = readRecipientSnapshot(row.recipientSnapshot);
  return {
    id: row.id,
    docType: row.docType,
    advance: row.advance,
    number: row.number,
    partnerId: row.partnerId,
    partnerName: recipient?.name ?? row.partner.name,
    revenueDate: fromDbDate(row.revenueDate ?? row.issueDate),
    title: row.title,
    issueDate: fromDbDate(row.issueDate),
    dueDate: fromDbDateOrNull(row.dueDate),
    total: row.total,
    balance: balanceOf(row),
    status: row.status,
    sentAt: row.sentAt,
    missingCardLink: needsInvoiceCardLink(row, row.cardLink),
    sentTo: row.sentTo,
    ...overdueOf(row, today),
    convertedTo: row.convertedTo[0] ?? null,
    recurring: recurringRefOf(row),
    receipt: receiptRefOf(row.receipts),
    createdAt: row.createdAt,
  };
}

interface InvoiceDocumentFilters {
  from?: string;
  to?: string;
  docType?: InvoiceDocType | "receipt";
  status?: InvoiceStatus;
  partnerId?: string;
  unpaid?: boolean;
  ids?: string[];
}

type DocumentKey = { id: string; issue_date: Date; kind: "invoice" | "receipt" | "draft" };

// Match balanceOf: the JSON amounts are integer strings and cancelled payments do not count.
const unpaidInvoice = Prisma.sql`(
  doc_type = 'invoice' AND status IN ('issued', 'sent')
  AND total > COALESCE((
    SELECT sum((payment->>'amount')::numeric + (payment->>'fee')::numeric)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(payments) = 'array' THEN payments ELSE '[]'::jsonb END) AS payments_in_force(payment)
    WHERE payment->>'cancelledAt' IS NULL AND payment->>'kind' IS DISTINCT FROM 'refund'
  ), 0)
)`;

/** Read only keys until the three lists have been merged, then load the selected rows. */
export async function listInvoiceDocumentsAfter(
  db: Db,
  filters: InvoiceDocumentFilters,
  options: { today: CalendarDate; after?: string; take: number },
) {
  const { docType, status, partnerId, unpaid, ids, from, to } = filters;
  const common = Prisma.sql`
    ${from ? Prisma.sql`AND issue_date >= ${from}::date` : Prisma.empty}
    ${to ? Prisma.sql`AND issue_date <= ${to}::date` : Prisma.empty}
    ${ids ? Prisma.sql`AND id = ANY(${ids}::text[])` : Prisma.empty}
  `;
  const sources: Prisma.Sql[] = [];
  if (docType !== "receipt") {
    sources.push(Prisma.sql`
      SELECT id, issue_date, 'invoice' AS kind FROM invoice WHERE TRUE
      ${docType ? Prisma.sql`AND doc_type = ${docType}::invoice_doc_type` : Prisma.empty}
      ${status ? Prisma.sql`AND status = ${status}::invoice_status` : Prisma.empty}
      ${partnerId !== undefined ? Prisma.sql`AND partner_id = ${partnerId}` : Prisma.empty}
      ${unpaid === undefined ? Prisma.empty : unpaid ? Prisma.sql`AND ${unpaidInvoice}` : Prisma.sql`AND NOT ${unpaidInvoice}`}
    `);
  }
  if ((!docType || docType === "receipt") && !unpaid) {
    if (!status || status === "issued" || status === "void")
      sources.push(Prisma.sql`
        SELECT id, issue_date, 'receipt' AS kind FROM receipt WHERE TRUE
        ${status === "void" ? Prisma.sql`AND voided_at IS NOT NULL` : status === "issued" ? Prisma.sql`AND voided_at IS NULL` : Prisma.empty}
        ${partnerId !== undefined ? Prisma.sql`AND recipient_partner_id = ${partnerId}` : Prisma.empty}
      `);
    if (!status || status === "draft")
      sources.push(Prisma.sql`
        SELECT id, issue_date, 'draft' AS kind FROM api_receipt_draft d
        WHERE issued_at IS NULL AND NOT EXISTS (SELECT 1 FROM receipt r WHERE r.id = d.id)
        ${partnerId !== undefined ? Prisma.sql`AND partner_id = ${partnerId}` : Prisma.empty}
      `);
  }
  if (!sources.length || ids?.length === 0) return options.after === undefined ? [] : null;

  function keys(condition: Prisma.Sql, take: number) {
    const pages = sources.map(
      (source) => Prisma.sql`(
      ${source} ${common} ${condition} ORDER BY issue_date DESC, id DESC LIMIT ${take}
    )`,
    );
    return db.$queryRaw<DocumentKey[]>`
      SELECT * FROM (${Prisma.join(pages, " UNION ALL ")}) AS page
      ORDER BY issue_date DESC, id DESC LIMIT ${take}
    `;
  }
  let condition = Prisma.empty;
  if (options.after !== undefined) {
    const [cursor] = await keys(Prisma.sql`AND id = ${options.after}`, 1);
    if (!cursor) return null;
    condition = Prisma.sql`AND (issue_date, id) < (${cursor.issue_date}::date, ${cursor.id})`;
  }
  const page = await keys(condition, options.take);
  const selected = (kind: DocumentKey["kind"]) =>
    page.filter((key) => key.kind === kind).map((key) => key.id);
  const [invoices, receipts, drafts] = await Promise.all([
    db.invoice.findMany({ where: { id: { in: selected("invoice") } }, include: listInclude }),
    db.receipt.findMany({
      where: { id: { in: selected("receipt") } },
      select: {
        id: true,
        voidedAt: true,
        number: true,
        recipientPartnerId: true,
        title: true,
        issueDate: true,
        amount: true,
      },
    }),
    db.apiReceiptDraft.findMany({
      where: { id: { in: selected("draft") } },
      select: { id: true, body: true },
    }),
  ]);
  const rows = [
    ...invoices.map((row) => ({ kind: "invoice" as const, row: toListRow(row, options.today) })),
    ...receipts.map((row) => ({ kind: "receipt" as const, row })),
    ...drafts.map((row) => ({ kind: "draft" as const, row })),
  ];
  const byId = new Map(rows.map((item) => [item.row.id, item]));
  return page.flatMap(({ id }) => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
}

/**
 * The list (18 §7): the matching rows by issue date (newest first, then the newest created), at most
 * `INVOICE_LIST_LIMIT`; the overdue invoices first (the oldest due date first); `pageSize` (50) per
 * page. A page past the end shows the last page.
 */
export async function listInvoices(
  db: Db,
  filters: InvoiceListFilters,
  page: number,
  options: { today: CalendarDate; pageSize?: number },
): Promise<InvoicePage> {
  const pageSize = options.pageSize ?? INVOICE_PAGE_SIZE;
  const bySent = filters.status === "sent";
  const rows = await db.invoice.findMany({
    where: invoicesWhere(filters),
    orderBy: bySent
      ? [{ sentAt: "desc" }, { id: "desc" }]
      : [{ issueDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    take: INVOICE_LIST_LIMIT + 1,
    include: listInclude,
  });
  const truncated = rows.length > INVOICE_LIST_LIMIT;
  const listed = rows.slice(0, INVOICE_LIST_LIMIT).map((row) => toListRow(row, options.today));
  const overdue = listed
    .filter((row) => row.overdue)
    .sort((a, b) => ((a.dueDate ?? "") < (b.dueDate ?? "") ? -1 : a.dueDate === b.dueDate ? 0 : 1));
  const ordered = bySent ? listed : [...overdue, ...listed.filter((row) => !row.overdue)];
  const pageCount = Math.max(1, Math.ceil(ordered.length / pageSize));
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), pageCount);
  return {
    rows: ordered.slice((current - 1) * pageSize, current * pageSize),
    total: ordered.length,
    page: current,
    pageSize,
    pageCount,
    truncated,
  };
}

/** The status and due-date predicates shared by 入金確認 and the home. */
function receivableInvoiceWhere(
  today: CalendarDate,
  status: "open" | "late" | "paid",
): Prisma.InvoiceWhereInput {
  return {
    docType: "invoice",
    status: status === "paid" ? "paid" : { in: ["issued", "sent"] },
    OR: [{ advance: true }, { journalEntry: { is: { status: "posted" } } }],
    ...(status === "late" ? { dueDate: { lt: toDbDate(today) } } : {}),
  };
}

/** Outstanding receivables (including matching targets), unsent documents and customer document drafts. */
export async function listActionInvoices(db: Db, today: CalendarDate): Promise<InvoiceListRow[]> {
  const rows = await db.invoice.findMany({
    where: {
      OR: [
        receivableInvoiceWhere(today, "open"),
        { status: "issued", sentAt: null },
        { status: "draft", docType: { in: [...CUSTOMER_DOCUMENT_TYPES] } },
      ],
    },
    include: listInclude,
  });
  return rows.map((row) => toListRow(row, today));
}

export function countOverdueReceivableInvoices(db: Db, today: CalendarDate) {
  return db.invoice.count({ where: receivableInvoiceWhere(today, "late") });
}

export function countOpenReceivableInvoices(db: Db, today: CalendarDate) {
  return db.invoice.count({ where: receivableInvoiceWhere(today, "open") });
}

export function countUnsentInvoices(db: Db) {
  return db.invoice.count({ where: invoicesWhere({ type: "all", status: "unsent" }) });
}

/** Independently of sending, select issued invoices by outstanding/paid status and due date. */
export async function listReceivableInvoices(
  db: Db,
  options: { today: CalendarDate; status: "open" | "late" | "paid"; page: number },
) {
  const where = receivableInvoiceWhere(options.today, options.status);
  const pageSize = INVOICE_PAGE_SIZE;
  const total = await db.invoice.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pageCount, Math.max(1, options.page));
  const rows = await db.invoice.findMany({
    where,
    orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { issueDate: "asc" }, { id: "asc" }],
    include: listInclude,
    skip: (page - 1) * pageSize,
    take: pageSize,
  });
  return { rows: rows.map((row) => toListRow(row, options.today)), total, page, pageCount };
}

const HOME_INVOICE_STATUSES = ["draft", "unsent", "sent"] as const;

/** The counts use the same predicates as the linked lists. Only a few summaries are read. */
export async function loadInvoiceHome(db: Db) {
  const [recent, counts] = await Promise.all([
    db.invoice.findMany({
      where: invoicesWhere({ type: "all", status: "active" }),
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: 4,
      select: {
        id: true,
        docType: true,
        number: true,
        title: true,
        total: true,
        status: true,
        recipientSnapshot: true,
        partner: { select: { name: true } },
      },
    }),
    Promise.all(
      HOME_INVOICE_STATUSES.map(async (status) => ({
        status,
        count: await db.invoice.count({ where: invoicesWhere({ type: "all", status }) }),
      })),
    ),
  ]);
  return {
    recent: recent.map(({ recipientSnapshot, partner, ...row }) => ({
      ...row,
      partnerName: readRecipientSnapshot(recipientSnapshot)?.name ?? partner.name,
    })),
    counts,
  };
}

// ---------------------------------------------------------------------------
// Reads: the detail (18 §9)
// ---------------------------------------------------------------------------

export interface InvoiceAmountDocLine {
  kind: "amount";
  date: CalendarDate | null;
  name: string;
  /** The quantity as text (`"1.5"`). */
  quantity: string;
  unit: string | null;
  unitPrice: UnitPrice;
  taxCategoryCode: string;
  /** 軽減税率: marked ※ on the document. */
  reduced: boolean;
  amount: Money;
}

export interface InvoiceTextDocLine {
  kind: "text";
  date: CalendarDate | null;
  name: string;
}

export type InvoiceDocLine = InvoiceAmountDocLine | InvoiceTextDocLine;

/** A tax category of the totals, as stored, with its name on the documents (「10%」「8%（軽減）」). */
export interface InvoiceRateRow extends InvoiceRateTotal {
  label: string;
}

/** 発行者: the copy once issued; the current settings for a draft. */
export interface InvoiceIssuerView {
  logoImage?: string;
  name: string | null;
  address: string | null;
  buildingName: string | null;
  sealImage?: string;
  representative: string | null;
  contactName: string | null;
  /** Shown only on a 適格請求書. */
  invoiceRegistrationNumber: string | null;
  invoiceRegisteredOn: CalendarDate | null;
  qualified: boolean;
  /** 振込先 of an invoice. */
  bankAccount: InvoiceBankAccount | null;
}

/** 宛名: the copy once issued; the current partner for a draft. */
export interface InvoiceRecipientView {
  partnerId: string;
  name: string;
  address: string | null;
  contactName: string | null;
  honorific: "company" | "individual" | "none";
  /** The partner's email: the default destination of 送付済みにする. */
  email: string | null;
  cc?: string[];
  partnerIsActive: boolean;
}

export interface InvoicePaymentRow {
  kind?: "advance" | "refund";
  printed?: boolean;
  memo?: string | null;
  id: string;
  paidOn: CalendarDate;
  walletId: string | null;
  walletName: string;
  walletTransactionId: string | null;
  amount: Money;
  fee: Money;
  /** 充当額 = 入金額 + 振込手数料. */
  applied: Money;
  applicationDate?: CalendarDate;
  journalEntry: { id: string; no: number } | null;
  createdAt: Date;
  createdBy: string;
  cancelled: boolean;
  cancelledAt: Date | null;
  cancelReason: string | null;
  reversalEntry: { id: string; no: number } | null;
}

/** The 売掛金 / 売上 entry of an invoice. */
export interface InvoiceEntryRef {
  id: string;
  no: number;
  voided: boolean;
  /** The reversal that cancels it, once voided. */
  reversal: { id: string; no: number } | null;
}

/** What can be done now; `blocked` says why not, for the state's own operations. */
export interface InvoiceActions {
  canEdit: boolean;
  canIssue: boolean;
  canDiscard: boolean;
  canSend: boolean;
  canPay: boolean;
  canVoid: boolean;
  /** The payments in force can be cancelled (no receipt in force, 18 §15.1). */
  canCancelPayment: boolean;
  /** 「この内容で定期請求を作る」: an issued, sent or paid invoice (18 §14.5). */
  canMakeRecurring: boolean;
  blocked: {
    edit: string | null;
    issue: string | null;
    discard: string | null;
    send: string | null;
    pay: string | null;
    void: string | null;
    cancelPayment: string | null;
  };
  /** The types a document can be converted into (issued 見積書 → 納品書 / 請求書, 納品書 → 請求書). */
  convertTo: InvoiceDocType[];
}

export type SupplierDetails =
  | { kind: "order"; deliveryDeadline: string | null; deliveryPlace: string | null }
  | { kind: "notice"; source: { kind: "document" | "manual"; id: string }; withheld: string };

function readSupplierDetails(value: unknown): SupplierDetails | null {
  if (!isRecord(value)) return null;
  if (value.kind === "order")
    return {
      kind: "order",
      deliveryDeadline: typeof value.deliveryDeadline === "string" ? value.deliveryDeadline : null,
      deliveryPlace: typeof value.deliveryPlace === "string" ? value.deliveryPlace : null,
    };
  const source = value.source;
  if (
    value.kind === "notice" &&
    isRecord(source) &&
    (source.kind === "document" || source.kind === "manual") &&
    typeof source.id === "string" &&
    typeof value.withheld === "string" &&
    /^\d+$/.test(value.withheld)
  ) {
    return {
      kind: "notice",
      source: { kind: source.kind, id: source.id },
      withheld: value.withheld,
    };
  }
  return null;
}

export interface InvoiceDetail {
  advance?: boolean;
  advances?: AdvanceSelection[];
  advanceRemaining?: Money;
  canonicalPartnerId?: string;
  id: string;
  docType: InvoiceDocType;
  /** Raw (`invoiceNumberLabel` shows a draft's as 「下書き」). */
  number: string;
  status: InvoiceStatus;
  partnerId: string;
  title: string | null;
  revenueDate?: CalendarDate | null;
  invoiceRounding?: InvoiceRounding;
  issueDate: CalendarDate;
  dueDate: CalendarDate | null;
  pricesIncludeTax: boolean;
  note: string | null;
  supplierDetails: SupplierDetails | null;
  deliveryDate: CalendarDate | null;
  deliveryDeadline: CalendarDate | null;
  deliveryPlace: string | null;
  paymentMethods?: string[];
  cardPaymentUrl?: string | null;
  cardPaymentActive?: boolean;
  invoicePage?: { created: boolean; stopped: boolean; lastOpenedAt: Date | null } | null;
  cardPaymentPaid?: boolean;
  cardPaymentProblem?: string | null;
  cardAmountProblem?: string | null;
  cardPaymentFailure?: string | null;
  cardPaymentSkipped?: boolean;
  paymentMethod: "bank_transfer" | "direct_debit" | "card" | "cash" | null;
  issuerContactName: string | null;
  /** Internal only; must never be included in InvoicePdfData or mail payloads. */
  internalMemo: string | null;
  revenueAccount: { id: string; code: string; name: string } | null;
  segment: { id: string; code: string; name: string } | null;
  issuer: InvoiceIssuerView;
  recipient: InvoiceRecipientView;
  /** 適格請求書 (else 区分記載請求書): the copy once issued, judged on the issue date for a draft. */
  qualified: boolean;
  lines: InvoiceDocLine[];
  /** Per tax category, as stored (never recomputed). */
  rates: InvoiceRateRow[];
  /** A line is 軽減税率 (「※ は軽減税率の対象です」 under the table). */
  hasReducedRate: boolean;
  amountExclusive: Money;
  taxTotal: Money;
  total: Money;
  /** 残高 (請求書 only). */
  balance: Money | null;
  overdue: boolean;
  overdueDays: number;
  /** The date of the last payment in force, once paid. */
  paidOn: CalendarDate | null;
  payments: InvoicePaymentRow[];
  cardAdjustments?: { id: string; date: CalendarDate; amount: bigint; label: string }[];
  /** 変換元 */
  source: InvoiceRef | null;
  consolidationSources: InvoiceRef[];
  billing: { billed: Money; remaining: Money } | null;
  orderId?: string | null;
  /** 変換先 (discarded drafts left out). */
  convertedTo: InvoiceRef[];
  /** 改訂元 and the immediate 修正版, including its draft if saved. */
  revisionSource: InvoiceRef | null;
  revision: InvoiceRef | null;
  /** 売掛金 / 売上 of an issued invoice. */
  journalEntry: InvoiceEntryRef | null;
  /** 記載事項の確認 (drafts only). */
  checklist: InvoiceChecklist | null;
  /** The number the issue would give now (drafts only; not reserved). */
  plannedNumber: string | null;
  draftReviewToken: string | null;
  issuedAt: Date | null;
  mailAttemptKey: Invoice["mailAttemptKey"];
  mailAttemptStatus: Invoice["mailAttemptStatus"];
  mailAttemptStartedAt: Invoice["mailAttemptStartedAt"];
  sentAt: Date | null;
  sentTo: string | null;
  lastPartnerSentTo?: string | null;
  voidedAt: Date | null;
  voidReason: string | null;
  /** The stored copy of the issued PDF (証憑 `invoice_out`, 18 §11); `null` until it is saved. */
  pdfDocumentId: string | null;
  /** Made from a 定期請求: 「定期請求: <名前>（2026年11月分）」 (18 §14.5). */
  recurring: InvoiceRecurringRef | null;
  /** The receipt in force (18 §15.4); the whole section comes from `getInvoiceReceipts`. */
  receipt: InvoiceReceiptRef | null;
  createdAt: Date;
  updatedAt: Date;
  actions: InvoiceActions;
}

function draftReviewToken(
  row: Pick<Invoice, "id" | "updatedAt">,
  issuer: InvoiceIssuerView | InvoiceIssuerSnapshot,
  recipient: InvoiceRecipientSnapshot & { email: string | null; partnerIsActive: boolean },
  {
    total,
    subtotalByRate,
    taxByRate,
    invoiceRounding,
  }: {
    total: bigint;
    subtotalByRate: unknown;
    taxByRate: unknown;
    invoiceRounding: InvoiceRounding;
  },
): string {
  const { name, address, contactName, honorific, email, partnerIsActive } = recipient;
  return createHash("sha256")
    .update(
      stableJson([
        row.id,
        row.updatedAt,
        issuer,
        { name, address, contactName, honorific, email, partnerIsActive },
        total,
        subtotalByRate,
        taxByRate,
        invoiceRounding,
      ]),
    )
    .digest("hex");
}

const detailInclude = {
  cardLink: true,
  partner: {
    select: {
      id: true,
      name: true,
      legalName: true,
      address: true,
      email: true,
      invoiceCc: true,
      isActive: true,
      mergedInto: {
        select: {
          id: true,
          name: true,
          legalName: true,
          address: true,
          email: true,
          invoiceCc: true,
          isActive: true,
        },
      },
    },
  },
  revenueAccount: { select: { id: true, code: true, name: true } },
  segment: { select: { id: true, code: true, name: true } },
  sourceInvoice: { select: refSelect },
  convertedTo: {
    where: RELATED_IN_FORCE,
    orderBy: { createdAt: "asc" },
    select: refSelect,
  },
  consolidationSources: { orderBy: { position: "asc" }, select: { source: { select: refSelect } } },
  consolidatedInto: {
    where: { invoice: { status: { not: "void" } } },
    select: { invoice: { select: refSelect } },
  },
  journalEntry: {
    select: {
      id: true,
      no: true,
      status: true,
      entryDate: true,
      reversal: { select: { id: true, no: true } },
    },
  },
  recurringInvoice: { select: { id: true, name: true } },
  receipts: receiptInForce,
} as const;

/** Why a payment or the invoice cannot be undone while a receipt is in force (18 §15.1). */
function receiptInForceMessage(number: string): string {
  return `領収書 ${number} を発行しています。先に領収書を無効にしてください`;
}

function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

/** Why a draft cannot be issued now, besides the checklist (no fiscal year, a closed date). */
export function issueDateProblem(
  docType: InvoiceDocType,
  issueDate: CalendarDate,
  fiscalYear: FiscalYear | null,
): string | null {
  if (!fiscalYear) return noFiscalYearMessage(issueDate);
  if (docType !== "invoice") return null;
  if (fiscalYear.status === "closed") {
    return `第 ${fiscalYear.no} 期は決算済みのため、この売上の計上日では発行できません。売上の計上日を変えてください`;
  }
  if (fiscalYear.status === "closing") {
    return `第 ${fiscalYear.no} 期は決算整理中のため、この売上の計上日では発行できません。売上の計上日を変えてください`;
  }
  const lockedThrough = fromDbDateOrNull(fiscalYear.lockedThrough);
  if (isLocked(issueDate, { lockedThrough })) {
    return `${displayDate(lockedThrough ?? issueDate)} までは締めています。売上の計上日を変えるか、設定 › 会計期間 で締めを戻してください`;
  }
  return null;
}

/** An invoice whose 売掛金 entry was voided on the transaction screen takes no payment. */
function voidedReceivableMessage(no: number): string {
  return `売掛金の仕訳 No. ${no} が取消済みです。書類を無効にして、必要なら複製して発行し直してください`;
}

function invoiceActions(input: {
  docType: InvoiceDocType;
  status: InvoiceStatus;
  sentAt: Date | null;
  balance: Money | null;
  activePayments: number;
  issueProblem: string | null;
  /** The number of the 売掛金 entry when it was voided elsewhere (the transaction screen). */
  voidedReceivableNo: number | null;
  /** The number of the receipt in force. */
  receiptNumber: string | null;
}): InvoiceActions {
  const { docType, status } = input;
  const draft = status === "draft";
  const canEdit = draft || canReviseQuote(input);
  const open = status === "issued" || status === "sent";
  const isVoid = status === "void";
  const notEditable = isVoid ? VOID_NOT_EDITABLE : ISSUED_NOT_EDITABLE;

  const canSend = open || (status === "paid" && input.sentAt === null);
  let send: string | null = null;
  if (draft) send = "下書きは送付済みにできません。先に発行してください";
  else if (isVoid) send = "無効の書類は送付済みにできません";
  else if (!canSend) send = "送付済みの記録があります";

  let pay: string | null = null;
  if (docType !== "invoice") pay = "入金を登録できるのは請求書だけです";
  else if (draft) pay = "下書きには入金を登録できません。先に発行してください";
  else if (isVoid) pay = "無効の書類には入金を登録できません";
  else if (input.voidedReceivableNo !== null)
    pay = voidedReceivableMessage(input.voidedReceivableNo);
  else if (status === "paid" || (input.balance ?? 0n) <= 0n) pay = "入金済みのため残高はありません";

  const receiptBlocked =
    input.receiptNumber === null ? null : receiptInForceMessage(input.receiptNumber);
  let voidBlocked: string | null = null;
  if (draft) voidBlocked = "下書きは無効にできません。破棄してください";
  else if (isVoid) voidBlocked = "この書類はすでに無効です";
  else if (receiptBlocked) voidBlocked = receiptBlocked;
  else if (input.activePayments > 0)
    voidBlocked = "入金が残っています。先に入金を取り消してください";

  let cancelPayment: string | null = null;
  if (input.activePayments === 0) cancelPayment = "取り消せる入金はありません";
  else if (receiptBlocked) cancelPayment = receiptBlocked;

  return {
    canEdit,
    canIssue: draft && input.issueProblem === null,
    canDiscard: draft,
    canSend,
    canPay: pay === null,
    canVoid: voidBlocked === null,
    canCancelPayment: cancelPayment === null,
    canMakeRecurring: docType === "invoice" && ISSUED_STATUSES.includes(status),
    blocked: {
      edit: canEdit ? null : notEditable,
      issue: draft ? input.issueProblem : null,
      discard: draft ? null : "破棄できるのは下書きだけです。発行済みの書類は無効にします",
      send,
      pay,
      void: voidBlocked,
      cancelPayment,
    },
    convertTo: ISSUED_STATUSES.includes(status) ? [...INVOICE_CONVERSIONS[docType]] : [],
  };
}

/** 取引先ごとに、直近に送付した書類の宛先 (18 §11). */
export async function lastPartnerMail(db: Db, partnerIds: string[]) {
  const rows = await db.invoice.findMany({
    where: { partnerId: { in: partnerIds }, sentAt: { not: null }, sentTo: { not: null } },
    orderBy: [{ sentAt: "desc" }, { id: "desc" }],
    distinct: ["partnerId"],
    select: { partnerId: true, sentTo: true },
  });
  return new Map(rows.map((row) => [row.partnerId, row.sentTo]));
}

/**
 * One document with everything the detail draws (18 §9): the document itself (issuer and recipient
 * from the copies once issued, from the current settings for a draft; the stored totals), its state,
 * balance and payments, the conversions, the 売掛金 entry, and for a draft the checklist and the
 * number the issue would give. `null` when not found.
 */
export async function getInvoiceDetail(
  db: Db,
  id: string,
  options: { today: CalendarDate; partnerMail?: Map<string, string | null> },
): Promise<InvoiceDetail | null> {
  const row = await db.invoice.findUnique({ where: { id }, include: detailInclude });
  if (!row) return null;
  const issueDate = fromDbDate(row.issueDate);
  const revenueDate = fromDbDateOrNull(row.journalEntry?.entryDate ?? row.revenueDate);
  const draft = row.status === "draft";
  const revisionSource = row.docType === "quote" ? row.sourceInvoice : null;

  const issuerCopy = readIssuerSnapshot(row.issuerSnapshot);
  const recipientCopy = readRecipientSnapshot(row.recipientSnapshot);
  const company = issuerCopy ? null : await loadIssuer(db);
  const qualified =
    !row.advance && (issuerCopy?.qualified ?? isQualifiedInvoice(company, issueDate));
  const issuer: InvoiceIssuerView = issuerCopy
    ? {
        ...issuerCopy,
        buildingName: issuerCopy.buildingName ?? null,
        contactName: issuerCopy.contactName ?? row.issuerContactName,
      }
    : {
        name: company?.name ?? null,
        address: company?.address ?? null,
        buildingName: company?.buildingName ?? null,
        sealImage: company?.sealImage,
        logoImage: company?.logoImage,
        representative: company?.representative ?? null,
        contactName: row.issuerContactName,
        invoiceRegistrationNumber: qualified ? (company?.invoiceRegistrationNumber ?? null) : null,
        invoiceRegisteredOn: qualified ? (company?.invoiceRegisteredOn ?? null) : null,
        qualified,
        bankAccount: row.docType === "invoice" ? (company?.bankAccount ?? null) : null,
      };
  const recipientPartner = row.issuedAt ? row.partner : (row.partner.mergedInto ?? row.partner);
  const recipient: InvoiceRecipientView = {
    partnerId: row.partnerId,
    name:
      recipientCopy?.name ??
      (row.issuedAt
        ? recipientPartner.name
        : (recipientPartner.legalName ?? recipientPartner.name)),
    address: recipientCopy ? recipientCopy.address : recipientPartner.address,
    contactName: row.issuedAt ? (recipientCopy?.contactName ?? null) : row.recipientContactName,
    honorific: row.issuedAt
      ? (recipientCopy?.honorific ?? "company")
      : row.recipientHonorific === "individual" || row.recipientHonorific === "none"
        ? row.recipientHonorific
        : "company",
    email: row.partner.mergedInto?.email ?? recipientPartner.email,
    cc: row.partner.mergedInto?.invoiceCc ?? recipientPartner.invoiceCc,
    partnerIsActive: recipientPartner.isActive,
  };

  const storedLines = readLines(row.lines);
  const lines: InvoiceDocLine[] = storedLines.map((line) =>
    line.kind === "text"
      ? { kind: "text", date: line.date, name: line.name }
      : {
          kind: "amount",
          date: line.date,
          name: line.name,
          quantity: row.advance ? "1" : line.quantity,
          unit: line.unit ?? null,
          unitPrice: row.advance ? BigInt(line.amount) : parseUnitPrice(line.unitPrice)!,
          taxCategoryCode: line.taxCategoryCode ?? "",
          reduced: (REDUCED_TAX_CATEGORY_CODES as readonly string[]).includes(line.taxCategoryCode),
          amount: BigInt(line.amount),
        },
  );
  const totals = storedTotals(row);

  const stored = readPayments(row.payments);
  const wallets = await db.wallet.findMany({
    where: { id: { in: unique(stored.flatMap((p) => (p.walletId ? [p.walletId] : []))) } },
    select: { id: true, name: true },
  });
  const walletNames = new Map(wallets.map((wallet) => [wallet.id, wallet.name]));
  const entryIds = unique(
    stored.flatMap((payment) =>
      payment.reversalEntryId
        ? [payment.journalEntryId, payment.reversalEntryId]
        : [payment.journalEntryId],
    ),
  );
  const entries = await db.journalEntry.findMany({
    where: { id: { in: entryIds } },
    select: { id: true, no: true },
  });
  const entryNos = new Map(entries.map((entry) => [entry.id, entry.no]));
  const entryRef = (entryId: string | null) => {
    const no = entryId ? entryNos.get(entryId) : undefined;
    return entryId && no !== undefined ? { id: entryId, no } : null;
  };
  const payments: InvoicePaymentRow[] = stored.map((payment) => {
    const amount = BigInt(payment.amount);
    const fee = BigInt(payment.fee);
    return {
      id: payment.id,
      paidOn: payment.paidOn,
      kind: payment.kind,
      printed: payment.printed,
      memo: payment.memo,
      walletId: payment.walletId ?? null,
      walletName:
        payment.kind === "advance"
          ? `前受金 ${payment.advanceNumber}`
          : (walletNames.get(payment.walletId!) ?? "（不明な口座）"),
      walletTransactionId: payment.walletTransactionId ?? null,
      amount,
      fee,
      applied: amount + fee,
      ...(payment.applicationEntryId && revenueDate ? { applicationDate: revenueDate } : {}),
      journalEntry: entryRef(payment.journalEntryId),
      createdAt: new Date(payment.createdAt),
      createdBy: payment.createdBy,
      cancelled: payment.cancelledAt !== null,
      cancelledAt: payment.cancelledAt ? new Date(payment.cancelledAt) : null,
      cancelReason: payment.cancelReason,
      reversalEntry: entryRef(payment.reversalEntryId),
    };
  });
  const inForce = payments.filter((payment) => !payment.cancelled);
  const balance = balanceOf(row);

  let checklist: InvoiceChecklist | null = null;
  let cardPaymentProblem: string | null = null;
  let amountProblem: string | null = null;
  let plannedNumber: string | null = null;
  let issueProblem: string | null = null;
  if (draft) {
    checklist = invoiceChecklist({
      advance: row.advance,
      issuer: company,
      issueDate,
      recipientName: row.partner.name,
      recipientHonorific:
        row.recipientHonorific === "individual" || row.recipientHonorific === "none"
          ? row.recipientHonorific
          : "company",
      lines: storedLines.map((line) => ({
        name: line.name,
        date: line.date,
        taxCategoryCode: line.kind === "amount" ? line.taxCategoryCode : "",
      })),
      totals,
    });
    const fiscalYear = await fiscalYearOn(db, issueDate);
    if (fiscalYear) plannedNumber = await nextNumber(db, row.docType, fiscalYear);
    issueProblem = checklist.ready
      ? !fiscalYear
        ? noFiscalYearMessage(issueDate)
        : issueDateProblem(
            row.advance ? "quote" : row.docType,
            revenueDate ?? issueDate,
            revenueDate ? await fiscalYearOn(db, revenueDate) : fiscalYear,
          )
      : checklist.items
          .filter((item) => item.state === "error")
          .map((item) => item.detail)
          .join(" / ");
    if (row.paymentMethods.includes("card")) {
      cardPaymentProblem = (await invoicePaymentSettings(db)).reason;
      const due = invoiceCardAmount(totals.total, readAdvances(row.advances));
      amountProblem = due === null ? null : cardAmountProblem(due);
      issueProblem = amountProblem ?? cardPaymentProblem ?? issueProblem;
    }
    if (revisionSource && !canReviseQuote(revisionSource)) issueProblem = QUOTE_REVISION_BLOCKED;
  }

  const lastPaid = inForce
    .filter((p) => p.kind !== "refund")
    .reduce<CalendarDate | null>(
      (latest, payment) => (latest === null || payment.paidOn > latest ? payment.paidOn : latest),
      null,
    );

  const actions = invoiceActions({
    docType: row.docType,
    status: row.status,
    sentAt: row.sentAt,
    balance,
    activePayments: inForce.filter((p) => !p.printed).length,
    issueProblem,
    voidedReceivableNo: row.journalEntry?.status === "voided" ? row.journalEntry.no : null,
    receiptNumber: row.receipts[0]?.number ?? null,
  });
  if (row.advance) actions.canMakeRecurring = false;
  const orderId =
    row.docType === "quote" ? await orderHook()?.quoteOrder(db, row.id) : row.dealOrderId;
  if (row.docType === "delivery" && orderId) {
    const quantities = await orderHook()?.quantities(db, [orderId], "invoice");
    if (
      !quantities?.some(
        (q) =>
          q.remaining !== "0" &&
          storedLines.some((line) => line.kind === "amount" && line.orderLineId === q.id),
      )
    )
      actions.convertTo = [];
  }
  if (row.docType === "quote" && orderId) actions.convertTo = [];
  const capacity =
    !orderId && (row.docType === "quote" || row.docType === "delivery")
      ? (await loadBillingCapacity(db, [row])).get(row.id)
      : undefined;
  const billing = capacity ? { billed: capacity.billed, remaining: capacity.remaining } : null;
  if (billing?.remaining === 0n) {
    actions.convertTo = actions.convertTo.filter((type) => type !== "invoice");
  }
  return {
    id: row.id,
    docType: row.docType,
    advance: row.advance,
    advances: readAdvances(row.advances),
    advanceRemaining: row.advance
      ? (await advanceStates(db, [row])).get(row.id)?.remaining
      : undefined,
    number: row.number,
    status: row.status,
    partnerId: row.partnerId,
    canonicalPartnerId: row.partner.mergedInto?.id ?? row.partnerId,
    title: row.title,
    issueDate,
    revenueDate,
    invoiceRounding: row.invoiceRounding,
    dueDate: fromDbDateOrNull(row.dueDate),
    pricesIncludeTax: row.pricesIncludeTax,
    note: row.note,
    supplierDetails: readSupplierDetails(row.supplierDetails),
    deliveryDate:
      row.docType === "delivery"
        ? (fromDbDateOrNull(row.deliveryDate) ?? issueDate)
        : fromDbDateOrNull(row.deliveryDate),
    deliveryDeadline: fromDbDateOrNull(row.deliveryDeadline),
    deliveryPlace: row.deliveryPlace,
    paymentMethods: row.cardLink?.skippedAt
      ? row.paymentMethods.filter((method) => method !== "card")
      : row.paymentMethods,
    cardPaymentUrl: row.cardLink?.url ?? null,
    cardPaymentActive: row.cardLink?.active ?? false,
    invoicePage:
      row.docType === "invoice" && row.status !== "void" && process.env.NIHO_FINANCE_PAGE_URL
        ? await (await import("./invoice-pages")).invoicePageState(db, id)
        : null,
    cardPaymentPaid: !!row.cardLink?.paidAt,
    cardPaymentProblem,
    cardAmountProblem: amountProblem,
    cardPaymentFailure: row.cardLink?.failure ?? null,
    cardPaymentSkipped: !!row.cardLink?.skippedAt,
    paymentMethod: invoicePaymentMethod(row.paymentMethod),
    issuerContactName: row.issuerContactName,
    internalMemo: row.internalMemo,
    revenueAccount: row.revenueAccount,
    segment: row.segment,
    issuer,
    recipient,
    qualified,
    lines,
    rates: storedRates(row),
    hasReducedRate: lines.some((line) => line.kind === "amount" && line.reduced),
    amountExclusive: totals.amountExclusive,
    taxTotal: totals.taxTotal,
    total: row.total,
    balance,
    ...overdueOf(row, options.today),
    paidOn: row.status === "paid" ? lastPaid : null,
    payments,
    cardAdjustments: row.cardLink
      ? (
          await db.walletTransaction.findMany({
            where: {
              cancelledAt: null,
              wallet: { stripeAccount: { id: row.cardLink.stripeAccountLinkId } },
              category: {
                in: ["refund", "payment_refund", "refund_failure", "dispute", "dispute_reversal"],
              },
              raw: { path: ["nihoFinanceInvoiceId"], equals: row.cardLink.metadataId },
            },
            select: { id: true, txnDate: true, amount: true, category: true },
            orderBy: [{ txnDate: "asc" }, { id: "asc" }],
          })
        ).map((line) => ({
          id: line.id,
          date: fromDbDate(line.txnDate),
          amount: line.amount,
          label:
            line.category === "dispute"
              ? "チャージバック"
              : line.category === "dispute_reversal"
                ? "チャージバックの取消"
                : line.category === "refund_failure"
                  ? "返金の失敗"
                  : "返金",
        }))
      : [],
    source: revisionSource ? null : row.sourceInvoice,
    consolidationSources: row.consolidationSources.map(({ source }) => source),
    billing,
    orderId: orderId ?? null,
    convertedTo: [
      ...row.convertedTo.filter((related) => related.docType !== "quote"),
      ...row.consolidatedInto.map(({ invoice }) => invoice),
    ],
    revisionSource,
    revision: row.convertedTo.find((related) => related.docType === "quote") ?? null,
    journalEntry: row.journalEntry
      ? {
          id: row.journalEntry.id,
          no: row.journalEntry.no,
          voided: row.journalEntry.status === "voided",
          reversal: row.journalEntry.reversal,
        }
      : null,
    checklist,
    plannedNumber,
    draftReviewToken: draft ? draftReviewToken(row, issuer, recipient, row) : null,
    issuedAt: row.issuedAt,
    mailAttemptKey: row.mailAttemptKey,
    mailAttemptStatus: row.mailAttemptStatus,
    mailAttemptStartedAt: row.mailAttemptStartedAt,
    sentAt: row.sentAt,
    sentTo: row.sentTo,
    lastPartnerSentTo:
      (options.partnerMail ?? (await lastPartnerMail(db, [row.partnerId]))).get(row.partnerId) ??
      null,
    voidedAt: row.voidedAt,
    voidReason: row.voidReason,
    pdfDocumentId: row.pdfDocumentId,
    recurring: recurringRefOf(row),
    receipt: receiptRefOf(row.receipts),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    actions,
  };
}

// ---------------------------------------------------------------------------
// Reads: the form, the deposit candidates, the history, the settings
// ---------------------------------------------------------------------------

export interface InvoiceIssuerInfo {
  logoImage?: string;
  name: string;
  address: string | null;
  buildingName: string | null;
  sealImage?: string;
  representative: string | null;
  invoiceRegistrationNumber: string | null;
  invoiceRegisteredOn: CalendarDate | null;
}

export interface InvoiceFormOptions {
  advances?: Awaited<ReturnType<typeof listAvailableAdvances>>;
  cardPaymentAvailable?: boolean;
  paymentMethods?: ParsedInvoiceDraft["paymentMethods"];
  billing?: BillingSettings;
  /** 顧客・両方・その他 (vendors left out unless named in `includeIds`). */
  partners: {
    billingTerms?: PaymentTerms | null;
    invoiceRounding?: InvoiceRounding | null;
    id: string;
    name: string;
    kind: PartnerKind;
    address: string | null;
    email: string | null;
    legalName?: string | null;
    contactName?: string | null;
    recipientHonorific?: "company" | "individual" | "none";
    defaultAccountId: string | null;
    defaultSegmentId: string | null;
    isActive: boolean;
  }[];
  /** Distinct item names from recently issued documents, for suggestions only. */
  itemSuggestions?: string[];
  items?: InvoiceItemValues[];
  /** 収益の科目 */
  revenueAccounts: {
    id: string;
    code: string;
    name: string;
    defaultSegmentId: string | null;
    isActive: boolean;
  }[];
  segments: { id: string; code: string; name: string; isActive: boolean }[];
  /** 売上の税区分, in the order of the totals. */
  taxCategories: { code: SalesTaxCategoryCode; name: string; isActive: boolean }[];
  /** Every rule: the form computes the totals with `computeInvoiceTotals` too. */
  taxRules: TaxRateRule[];
  fiscalYears: {
    id: string;
    no: number;
    startDate: CalendarDate;
    endDate: CalendarDate;
    lockedThrough: CalendarDate | null;
    status: FiscalYearStatus;
    consumptionTax: ConsumptionTaxMethod;
    accountingMethod: AccountingMethod;
  }[];
  /** 入金先: active wallets on an asset account (bank, cash, Stripe …). */
  wallets: {
    id: string;
    name: string;
    kind: WalletKind;
    accountName: string;
    subAccountName: string | null;
  }[];
  /** For the checklist (`invoiceChecklist`); `null` before the company is registered. */
  issuer: InvoiceIssuerInfo | null;
  bankAccount: InvoiceBankAccount | null;
  defaults: {
    /** 4040 or 4000 */
    revenueAccountId: string | null;
    /** 受託 or 共通 */
    segmentId: string | null;
    taxCategoryCode: SalesTaxCategoryCode;
  };
}

export const issuedInvoiceItems = {
  status: { in: ["issued", "sent", "paid"] },
} satisfies Prisma.InvoiceWhereInput;

export async function activeInvoiceItems(db: Db, includeStopped = false) {
  return db.invoiceItem.findMany({
    where: includeStopped ? {} : { isActive: true },
    orderBy: { name: "asc" },
    select: {
      name: true,
      code: true,
      unitPrice: true,
      pricesIncludeTax: true,
      unit: true,
      taxCategoryCode: true,
      isActive: true,
    },
  });
}

export const defaultInvoiceTaxCategory = "sales_10";

/**
 * The choices of the new and edit forms (18 §8): active rows, plus the rows named in `includeIds`
 * even when inactive (a draft keeps its values; `isActive` tells).
 */
export async function loadInvoiceFormOptions(
  db: Db,
  options: { includeIds?: readonly string[]; supplier?: boolean } = {},
): Promise<InvoiceFormOptions> {
  const include = unique(options.includeIds ?? []);
  const activeOr = { OR: [{ isActive: true }, { id: { in: include } }] };
  const partners = await db.partner.findMany({
    where: {
      OR: [
        {
          isActive: true,
          kind: { in: options.supplier ? ["vendor", "both"] : ["customer", "both", "other"] },
        },
        { id: { in: include } },
      ],
    },
    orderBy: [{ nameKana: { sort: "asc", nulls: "last" } }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      kind: true,
      address: true,
      email: true,
      legalName: true,
      contactName: true,
      recipientHonorific: true,
      isIndividual: true,
      ...billingSelect,
      defaultAccountId: true,
      defaultSegmentId: true,
      isActive: true,
    },
  });
  const catalog = await activeInvoiceItems(db, true);
  const registered = new Set(catalog.map((item) => item.name.normalize("NFKC").trim()));
  const items = catalog.filter((item) => item.isActive);
  const recentItems = await db.invoice.findMany({
    where: issuedInvoiceItems,
    orderBy: { issuedAt: "desc" },
    take: 60,
    select: { lines: true },
  });
  const itemSuggestions = unique(
    recentItems.flatMap((invoice) =>
      readLines(invoice.lines)
        .filter((line): line is StoredInvoiceAmountLine => line.kind === "amount")
        .map((line) => line.name.trim())
        .filter((name) => name && !registered.has(name.normalize("NFKC").trim())),
    ),
  ).slice(0, 20);
  const revenueAccounts = await db.account.findMany({
    where: { kind: "revenue", ...activeOr },
    orderBy: { code: "asc" },
    select: {
      id: true,
      code: true,
      name: true,
      defaultSegmentId: true,
      isActive: true,
      standardChart: true,
    },
  });
  const segments = await db.segment.findMany({
    where: activeOr,
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
    select: { id: true, code: true, name: true, isActive: true },
  });
  const categories = await db.taxCategory.findMany({
    where: { code: { in: [...SALES_TAX_CATEGORY_CODES] } },
    select: { code: true, name: true, isActive: true },
  });
  const fiscalYears = await db.fiscalYear.findMany({ orderBy: { no: "asc" } });
  const wallets = await db.wallet.findMany({
    where: { isActive: true, account: { kind: "asset", isActive: true } },
    orderBy: { id: "asc" },
    include: { account: { select: { name: true } }, subAccount: { select: { name: true } } },
  });
  const issuer = await loadIssuer(db);
  const { account: defaultAccount, segment: defaultSegment } = invoiceDefaults(
    revenueAccounts,
    await db.segment.findMany({ select: { id: true, code: true, isActive: true } }),
  );
  const paymentSettings = await invoicePaymentSettings(db);
  return {
    billing: await loadBillingSettings(db),
    partners: partners.map(({ isIndividual, ...partner }) => ({
      billingTerms: billingTerms(partner),
      ...partner,
      recipientHonorific: partnerHonorific(
        partner.recipientHonorific,
        isIndividual === true || !!partner.contactName,
      ),
    })),
    itemSuggestions,
    items,
    revenueAccounts,
    segments,
    taxCategories: categories
      .map((category) => ({ ...category, code: category.code as SalesTaxCategoryCode }))
      .sort((a, b) => (SALES_ORDER.get(a.code) ?? 99) - (SALES_ORDER.get(b.code) ?? 99)),
    taxRules: await loadTaxRules(db),
    fiscalYears: fiscalYears.map((year) => ({
      id: year.id,
      no: year.no,
      startDate: fromDbDate(year.startDate),
      endDate: fromDbDate(year.endDate),
      lockedThrough: fromDbDateOrNull(year.lockedThrough),
      status: year.status,
      consumptionTax: year.consumptionTax,
      accountingMethod: year.accountingMethod,
    })),
    wallets: wallets.map((wallet) => ({
      id: wallet.id,
      name: wallet.name,
      kind: wallet.kind,
      accountName: wallet.account.name,
      subAccountName: wallet.subAccount?.name ?? null,
    })),
    issuer: issuer
      ? {
          name: issuer.name,
          address: issuer.address,
          buildingName: issuer.buildingName,
          sealImage: issuer.sealImage,
          logoImage: issuer.logoImage,
          representative: issuer.representative,
          invoiceRegistrationNumber: issuer.invoiceRegistrationNumber,
          invoiceRegisteredOn: issuer.invoiceRegisteredOn,
        }
      : null,
    advances: options.supplier ? [] : await listAvailableAdvances(db),
    bankAccount: issuer?.bankAccount ?? null,
    cardPaymentAvailable: !paymentSettings.reason,
    paymentMethods: paymentSettings.methods,
    defaults: {
      revenueAccountId: defaultAccount?.id ?? null,
      segmentId: defaultSegment?.id ?? null,
      taxCategoryCode: defaultInvoiceTaxCategory,
    },
  };
}

/** A line of the form, as text. */
export interface InvoiceLineFormValues {
  orderLineId?: string;
  kind: "amount" | "text";
  date: string;
  name: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  taxCategoryCode: string;
}

/** The values of the new / edit form (strings, as the form holds them). */
export interface InvoiceDraftFormValues {
  advance?: boolean;
  advances?: AdvanceSelection[];
  docType: InvoiceDocType;
  partnerId: string;
  recipientContactName: string;
  recipientHonorific: "company" | "individual" | "none";
  title: string;
  issueDate: string;
  revenueDate?: string;
  recurring?: boolean;
  dueDate: string;
  pricesIncludeTax: boolean;
  note: string;
  deliveryDate?: string;
  deliveryDeadline?: string;
  deliveryPlace?: string;
  paymentMethods?: ParsedInvoiceDraft["paymentMethods"];
  paymentMethod: "bank_transfer" | "direct_debit" | "card" | "cash" | "";
  issuerContactName: string;
  internalMemo: string;
  revenueAccountId: string;
  segmentId: string;
  sourceInvoiceId: string;
  dealOrderId?: string;
  orderQuantities?: OrderQuantity[];
  /** 受注から作るとき: 残りのある行すべて。割合で数量を入れ直すのに使う。 */
  orderLines?: InvoiceLineFormValues[];
  lines: InvoiceLineFormValues[];
}

/** A document whose body fills a form: edited (a draft), converted (`from`) or copied (`copy`). */
export interface InvoiceDraftSource extends InvoiceRef {
  values: InvoiceDraftFormValues;
  revisionSource: InvoiceRef | null;
  revisionDraftId: string | null;
}

/**
 * The body of a document as the form's initial values (18 §8): the edit form takes them as they
 * are; a conversion or a copy changes the type, the dates and the source as the screen decides.
 * The 定期請求 and its month are not values: a copy is never tied to the recurring invoice (§14.2).
 */
export async function loadInvoiceDraftInput(
  db: Db,
  id: string,
): Promise<InvoiceDraftSource | null> {
  const row = await db.invoice.findUnique({
    where: { id },
    include: {
      cardLink: { select: { skippedAt: true } },
      sourceInvoice: { select: refSelect },
      convertedTo: { where: QUOTE_REVISION_DRAFT, take: 1, select: { id: true } },
    },
  });
  if (!row) return null;
  const supplier = readSupplierDetails(row.supplierDetails);
  const dueDate = fromDbDateOrNull(row.dueDate);
  const connection = await invoiceConnection(db, row.id);
  const orderIds = await connectedOrders(db, connection);
  const quantities = orderIds.length
    ? await orderHook()?.quantities(
        db,
        orderIds,
        row.docType === "delivery" ? "delivery" : "invoice",
        row.id,
      )
    : undefined;
  return {
    id: row.id,
    docType: row.docType,
    number: row.number,
    status: row.status,
    revisionSource: row.docType === "quote" ? row.sourceInvoice : null,
    revisionDraftId: row.convertedTo[0]?.id ?? null,
    values: {
      docType: row.docType,
      advance: row.advance,
      advances: readAdvances(row.advances),
      partnerId: row.partnerId,
      recipientContactName:
        (row.issuedAt
          ? readRecipientSnapshot(row.recipientSnapshot)?.contactName
          : row.recipientContactName) ?? "",
      recipientHonorific: row.issuedAt
        ? (readRecipientSnapshot(row.recipientSnapshot)?.honorific ?? "company")
        : row.recipientHonorific === "individual" || row.recipientHonorific === "none"
          ? row.recipientHonorific
          : "company",
      title: row.title ?? "",
      issueDate: fromDbDate(row.issueDate),
      revenueDate: fromDbDateOrNull(row.revenueDate) ?? "",
      recurring: !!row.recurringInvoiceId,
      dueDate: dueDate ?? "",
      pricesIncludeTax: row.pricesIncludeTax,
      note: row.note ?? "",
      deliveryDate: fromDbDateOrNull(row.deliveryDate) ?? "",
      deliveryDeadline:
        fromDbDateOrNull(row.deliveryDeadline) ??
        (supplier?.kind === "order" ? (supplier.deliveryDeadline ?? "") : ""),
      deliveryPlace:
        row.deliveryPlace ?? (supplier?.kind === "order" ? (supplier.deliveryPlace ?? "") : ""),
      paymentMethods: row.docType === "invoice" ? formPaymentMethods(row) : undefined,
      paymentMethod: invoicePaymentMethod(row.paymentMethod) ?? "",
      issuerContactName:
        (row.issuedAt
          ? readIssuerSnapshot(row.issuerSnapshot)?.contactName
          : row.issuerContactName) ?? "",
      internalMemo: row.internalMemo ?? "",
      revenueAccountId: row.revenueAccountId ?? "",
      segmentId: row.segmentId ?? "",
      sourceInvoiceId: row.sourceInvoiceId ?? "",
      dealOrderId: row.dealOrderId ?? undefined,
      orderQuantities: quantities,
      lines: readLines(row.lines).map((line) =>
        line.kind === "text"
          ? {
              kind: "text",
              date: line.date ?? "",
              name: line.name,
              quantity: "",
              unit: "",
              unitPrice: "",
              taxCategoryCode: "",
            }
          : {
              kind: "amount",
              date: line.date ?? "",
              name: line.name,
              quantity: row.advance ? "1" : line.quantity,
              orderLineId: line.orderLineId,
              unit: line.unit ?? "",
              unitPrice: row.advance ? line.amount : line.unitPrice,
              taxCategoryCode: row.advance ? "sales_out" : line.taxCategoryCode,
            },
      ),
    },
  };
}

/** 受注につながる納品書から請求書を作るときの行と、行ごとの請求の残り（31 §2.2）。 */
export async function orderInvoiceLines(db: Db, source: InvoiceDraftSource) {
  const orderId = source.values.dealOrderId;
  const quantities = (orderId && (await orderHook()?.quantities(db, [orderId], "invoice"))) || [];
  const billed = await billedSources(db, [source.id]);
  return {
    quantities,
    ...takeOrderLines(
      source.values.lines,
      new Map(quantities.map((row) => [row.id, parseQuantity(row.remaining) ?? 0n])),
      !billed.has(source.id),
    ),
  };
}

/** A statement line that can pay the invoice (18 §9.4). */
export interface DepositCandidate {
  id: string;
  walletId: string;
  walletName: string;
  txnDate: CalendarDate;
  description: string;
  counterparty: string | null;
  amount: Money;
  /** 残高 − 入金額: the shortfall (a fee or a partial payment). */
  difference: Money;
}

/**
 * Unhandled deposits that can pay an issued invoice: `pending` statement lines with a positive amount
 * on active asset wallets, dated on or after the issue date and not above the balance, the 200 newest
 * read; the 20 closest to the balance (then the newest) are offered. Empty when nothing is payable.
 */
export async function loadDepositCandidates(
  db: Db,
  invoiceId: string,
): Promise<DepositCandidate[]> {
  const invoice = await db.invoice.findUnique({
    where: { id: invoiceId },
    include: { journalEntry: { select: { entryDate: true } } },
  });
  if (!invoice || invoice.docType !== "invoice") return [];
  if (invoice.status !== "issued" && invoice.status !== "sent") return [];
  const balance = balanceOf(invoice) ?? 0n;
  if (balance <= 0n || (!invoice.advance && !invoice.journalEntry)) return [];
  const rows = await db.walletTransaction.findMany({
    where: {
      cancelledAt: null,
      status: "pending",
      amount: { gt: 0n },
      txnDate: {
        gte: toDbDate(
          invoicePaymentStart(
            fromDbDate(invoice.issueDate),
            fromDbDate(invoice.journalEntry?.entryDate ?? invoice.issueDate),
          ),
        ),
      },
      wallet: { isActive: true, account: { kind: "asset" } },
    },
    orderBy: [{ txnDate: "desc" }, { id: "desc" }],
    take: CANDIDATE_SCAN,
    include: { wallet: { select: { name: true } } },
  });
  return rows
    .filter((row) => row.amount <= balance)
    .map((row) => ({
      id: row.id,
      walletId: row.walletId,
      walletName: row.wallet.name,
      txnDate: fromDbDate(row.txnDate),
      description: row.descriptionRaw,
      counterparty: row.counterpartyRaw,
      amount: row.amount,
      difference: balance - row.amount,
    }))
    .sort((a, b) => {
      if (a.difference !== b.difference) return a.difference < b.difference ? -1 : 1;
      return a.txnDate === b.txnDate ? 0 : a.txnDate > b.txnDate ? -1 : 1;
    })
    .slice(0, CANDIDATE_LIMIT);
}

/** An invoice a statement line can pay (18 §9.4: 明細から「この請求に充てる」). */
export interface InvoiceForDeposit {
  revenueDate: CalendarDate;
  id: string;
  partnerId: string;
  number: string;
  partnerName: string;
  title: string | null;
  issueDate: CalendarDate;
  dueDate: CalendarDate | null;
  total: Money;
  balance: Money;
  /** 残高 − 入金額: the shortfall (a fee or a partial payment). */
  difference: Money;
  overdue: boolean;
}

function paymentCandidates(date: Date): Prisma.InvoiceWhereInput {
  return {
    OR: [
      { advance: true, issueDate: { lte: date } },
      {
        journalEntry: { status: "posted" },
        OR: [{ issueDate: { lte: date } }, { journalEntry: { entryDate: { lte: date } } }],
      },
    ],
  };
}

export async function listReceivableInvoiceTargets(
  db: Db,
  depositDate: CalendarDate,
  today: CalendarDate,
) {
  const rows = await db.invoice.findMany({
    where: {
      ...receivableInvoiceWhere(today, "open"),
      ...paymentCandidates(toDbDate(depositDate)),
    },
    orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { id: "asc" }],
    select: {
      id: true,
      docType: true,
      number: true,
      issueDate: true,
      journalEntry: { select: { entryDate: true } },
      total: true,
      payments: true,
      title: true,
      dueDate: true,
      partnerId: true,
      partner: { select: { name: true, nameKana: true } },
    },
  });
  return rows.flatMap((row) => {
    const balance = balanceOf(row);
    return balance && balance > 0n
      ? [
          {
            id: row.id,
            number: row.number,
            revenueDate: fromDbDate(row.journalEntry?.entryDate ?? row.issueDate),
            issueDate: fromDbDate(row.issueDate),
            partnerId: row.partnerId,
            partnerName: row.partner.name,
            partnerKana: row.partner.nameKana,
            title: row.title,
            dueDate: fromDbDateOrNull(row.dueDate),
            balance,
          },
        ]
      : [];
  });
}

/** A deposit of the statement and the invoices it can pay. */
export interface DepositForInvoices {
  line: {
    id: string;
    walletId: string;
    walletName: string;
    txnDate: CalendarDate;
    description: string;
    counterparty: string | null;
    amount: Money;
  };
  /** Why the line cannot pay an invoice (owner-facing); `null` when it can. */
  problem: string | null;
  /** Nearest to the amount first (an exact match first), then the oldest due date. */
  invoices: InvoiceForDeposit[];
}

/**
 * 明細から「この請求に充てる」 (18 §9.4, S5's statement screen): a `pending` deposit on an active asset
 * wallet and the issued (or sent) invoices it can pay: issued on or before the deposit, with a
 * balance of at least its amount, and a 売掛金 entry still in force. `null` when the line is missing.
 */
export async function loadInvoicesForDeposit(
  db: Db,
  walletTransactionId: string,
  options: { today: CalendarDate },
): Promise<DepositForInvoices | null> {
  const row = await db.walletTransaction.findUnique({
    where: { cancelledAt: null, id: walletTransactionId },
    include: {
      wallet: { select: { name: true, isActive: true, account: { select: { kind: true } } } },
    },
  });
  if (!row) return null;
  const line: DepositForInvoices["line"] = {
    id: row.id,
    walletId: row.walletId,
    walletName: row.wallet.name,
    txnDate: fromDbDate(row.txnDate),
    description: row.descriptionRaw,
    counterparty: row.counterpartyRaw,
    amount: row.amount,
  };
  let problem: string | null = null;
  if (row.status !== "pending") {
    problem = "この明細は処理済みです。未処理の入金の明細から選んでください";
  } else if (row.amount <= 0n) {
    problem = "出金の明細は請求に充てられません。入金の明細から選んでください";
  } else if (!row.wallet.isActive || row.wallet.account.kind !== "asset") {
    problem = `口座「${row.wallet.name}」の明細は請求に充てられません。銀行などの有効な口座の入金から選んでください`;
  }
  if (problem) return { line, problem, invoices: [] };

  const rows = await db.invoice.findMany({
    where: {
      docType: "invoice",
      status: { in: ["issued", "sent"] },
      ...paymentCandidates(row.txnDate),
    },
    orderBy: [{ journalEntry: { entryDate: "asc" } }, { id: "asc" }],
    take: INVOICE_LIST_LIMIT,
    include: {
      partner: { select: { name: true } },
      journalEntry: { select: { status: true, entryDate: true } },
    },
  });
  const invoices = rows
    .filter((invoice) => invoice.journalEntry?.status !== "voided")
    .flatMap((invoice): InvoiceForDeposit[] => {
      const balance = balanceOf(invoice) ?? 0n;
      if (balance < row.amount) return [];
      const recipient = readRecipientSnapshot(invoice.recipientSnapshot);
      return [
        {
          id: invoice.id,
          partnerId: invoice.partnerId,
          number: invoice.number,
          partnerName: recipient?.name ?? invoice.partner.name,
          title: invoice.title,
          issueDate: fromDbDate(invoice.issueDate),
          revenueDate: fromDbDate(invoice.journalEntry?.entryDate ?? invoice.issueDate),
          dueDate: fromDbDateOrNull(invoice.dueDate),
          total: invoice.total,
          balance,
          difference: balance - row.amount,
          overdue: overdueOf(invoice, options.today).overdue,
        },
      ];
    })
    .sort((a, b) => {
      if (a.difference !== b.difference) return a.difference < b.difference ? -1 : 1;
      const due = (value: CalendarDate | null) => value ?? "9999-12-31";
      return due(a.dueDate) < due(b.dueDate) ? -1 : due(a.dueDate) > due(b.dueDate) ? 1 : 0;
    })
    .slice(0, CANDIDATE_LIMIT);
  return { line, problem: null, invoices };
}

export interface InvoiceHistoryRow {
  id: string;
  /** `invoice`, or `receipt` for the operations of its receipts (18 §15.4). */
  entity: string;
  at: Date;
  actor: string;
  action: string;
  before: Prisma.JsonValue | null;
  after: Prisma.JsonValue | null;
  reason: string | null;
}

/**
 * The audit log of the document (`entity = invoice`) with the operations of its receipts
 * (`entity = receipt`, 18 §15.4), oldest first (18 §9.5). Read only.
 */
export async function loadInvoiceHistory(db: Db, invoiceId: string): Promise<InvoiceHistoryRow[]> {
  const receipts = await db.receipt.findMany({ where: { invoiceId }, select: { id: true } });
  const rows = await db.auditLog.findMany({
    where: {
      OR: [
        { entity: "invoice", entityId: invoiceId },
        ...(receipts.length > 0
          ? [{ entity: "receipt", entityId: { in: receipts.map((receipt) => receipt.id) } }]
          : []),
      ],
    },
    orderBy: [{ at: "asc" }, { id: "asc" }],
  });
  return rows.map((row) => ({
    id: row.id,
    entity: row.entity,
    at: row.at,
    actor: row.actor,
    action: row.action,
    before: row.before,
    after: row.after,
    reason: row.reason,
  }));
}

/** 請求の設定 (18 §10): the issuer on the document and the 振込先. */
export interface InvoiceSettings {
  /** `null` before the company is registered. */
  issuer: InvoiceIssuerInfo | null;
  bankAccount: InvoiceBankAccount | null;
}

export async function getInvoiceSettings(db: Db): Promise<InvoiceSettings> {
  const issuer = await loadIssuer(db);
  if (!issuer) return { issuer: null, bankAccount: null };
  const { bankAccount, ...info } = issuer;
  return { issuer: info, bankAccount };
}

// ---------------------------------------------------------------------------
// Writes: drafts (18 §8)
// ---------------------------------------------------------------------------

interface DraftFields {
  advance?: boolean;
  advances?: ParsedInvoiceDraft["advances"];
  revenueDate?: CalendarDate | null;
  deliveryDate?: CalendarDate | null;
  deliveryDeadline?: CalendarDate | null;
  deliveryPlace?: string | null;
  partnerId: string;
  recipientContactName?: string | null;
  recipientHonorific?: "company" | "individual" | "none";
  title: string | null;
  issueDate: CalendarDate;
  dueDate: CalendarDate | null;
  pricesIncludeTax: boolean;
  note: string | null;
  paymentMethods?: string[];
  paymentMethod?: "bank_transfer" | "direct_debit" | "card" | "cash" | null;
  issuerContactName?: string | null;
  internalMemo?: string | null;
  revenueAccountId: string | null;
  segmentId: string | null;
  lines: ParsedInvoiceDocumentLine[];
}

function usableRevenueAccount(account: Account | null): account is Account {
  return account !== null && account.kind === "revenue" && account.isActive;
}

/** The chosen revenue account, or the partner's default revenue account, or 4040 / 4000 (18 §8). */
export async function resolveRevenueAccount(
  tx: Tx,
  accountId: string | null,
  partnerDefaultId: string | null,
): Promise<Account> {
  const field = "revenueAccountId";
  if (accountId) {
    const account = await tx.account.findUnique({ where: { id: accountId } });
    if (!account) {
      throw new SettingsError("売上の科目が見つかりません。一覧から選んでください", { field });
    }
    if (account.kind !== "revenue") {
      throw new SettingsError("売上の科目は収益の科目から選んでください", { field });
    }
    if (!account.isActive) {
      throw new SettingsError(`勘定科目「${account.name}」は無効です。有効な科目を選んでください`, {
        field,
      });
    }
    return account;
  }
  if (partnerDefaultId) {
    const account = await tx.account.findUnique({ where: { id: partnerDefaultId } });
    if (usableRevenueAccount(account)) return account;
  }
  const accounts = await tx.account.findMany({
    where: { kind: "revenue", code: { in: [CONTRACT_REVENUE_ACCOUNT_CODE, SALES_ACCOUNT_CODE] } },
  });
  const fallback = invoiceDefaults(accounts, []).account;
  if (!fallback) {
    throw new SettingsError("売上の科目を選んでください", { field });
  }
  return fallback;
}

/** The chosen segment, or the first active default (account, partner), or 受託 / 共通 (18 §8). */
export async function resolveSegment(
  tx: Tx,
  segmentId: string | null,
  defaults: readonly (string | null)[],
): Promise<string | null> {
  if (segmentId) {
    const segment = await tx.segment.findUnique({ where: { id: segmentId } });
    if (!segment) {
      throw new SettingsError("セグメントが見つかりません。一覧から選んでください", {
        field: "segmentId",
      });
    }
    if (!segment.isActive) {
      throw new SettingsError(
        `セグメント「${segment.name}」は無効です。有効なセグメントを選んでください`,
        { field: "segmentId" },
      );
    }
    return segment.id;
  }
  for (const id of defaults) {
    if (!id) continue;
    const segment = await tx.segment.findUnique({ where: { id } });
    if (segment?.isActive) return segment.id;
  }
  const segments = await tx.segment.findMany({
    where: { code: { in: [CONTRACT_SEGMENT_CODE, CORPORATE_SEGMENT_CODE] } },
  });
  return invoiceDefaults([], segments).segment?.id ?? null;
}

/** Lock every selected document and the quote behind each selected delivery in one order. */
export function orderHook() {
  return features.find((f) => f.orderDocuments)?.orderDocuments;
}
async function invoiceConnection(db: Db, id: string) {
  const row = await db.invoice.findUniqueOrThrow({
    where: { id },
    select: {
      dealOrderId: true,
      advances: true,
      sourceInvoiceId: true,
      consolidationSources: { select: { sourceId: true }, orderBy: { position: "asc" } },
    },
  });
  return {
    orderId: row.dealOrderId,
    advanceIds: readAdvances(row.advances).map((a) => a.invoiceId),
    sourceIds: row.sourceInvoiceId
      ? [row.sourceInvoiceId]
      : row.consolidationSources.map((s) => s.sourceId),
  };
}
async function connectedOrders(db: Db, connection: OrderConnection) {
  if (connection.orderId) return [connection.orderId];
  if (!connection.sourceIds.length) return [];
  const sources = await db.invoice.findMany({
    where: { id: { in: connection.sourceIds } },
    select: { dealOrderId: true },
  });
  return sources.flatMap((s) => (s.dealOrderId ? [s.dealOrderId] : []));
}
export async function lockInvoiceForWrite(tx: Tx, id: string) {
  const before = await invoiceConnection(tx, id);
  if (before.advanceIds.length) await lockSettings(tx, "partners");
  await orderHook()?.lock(tx, before);
  const [current] = await lockInvoiceSources(
    tx,
    unique([id, ...before.sourceIds, ...before.advanceIds]),
  );
  if (!current || stableJson(before) !== stableJson(await invoiceConnection(tx, id)))
    throw new SettingsError("画面を読み込み直してください");
  return current;
}
async function checkOrder(
  tx: Tx,
  connection: OrderConnection,
  doc: { id?: string; docType: string; lines: DraftDocumentLine[] },
) {
  const hook = orderHook();
  if (hook) await hook.check(tx, connection, doc);
  else if (connection.orderId || doc.lines.some((l) => l.kind === "amount" && l.orderLineId))
    throw new SettingsError("受注を選び直してください");
}
export async function lockInvoiceSources(tx: Tx, ids: readonly string[]): Promise<Invoice[]> {
  const sources = await tx.invoice.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, docType: true, sourceInvoiceId: true },
  });
  if (sources.length !== ids.length) throw new SettingsError("変換元の書類が見つかりません");
  const parents = new Map(
    (await billingQuotes(tx)).map((quote) => [quote.id, quote.sourceInvoiceId]),
  );
  const order = new Set(sources.flatMap((source) => billingSourceFamily(source, parents)));
  const locked = new Map<string, Invoice>();
  for (const key of [...order].sort()) locked.set(key, await lockInvoice(tx, key));
  return ids.map((id) => {
    const source = locked.get(id);
    if (!source) throw new SettingsError("変換元の書類が見つかりません");
    return source;
  });
}

/** Tax-inclusive lines for a source whose amount is already partly reserved by another invoice. */
export function partialBillingLines(
  rates: readonly InvoiceRateRow[],
  remaining: Money,
  date: CalendarDate,
) {
  const amounts = allocateInvoiceAmount(
    remaining,
    rates.map((rate) => (rate.amountInclusive > 0n ? rate.amountInclusive : 0n)),
  );
  return rates.flatMap((rate, index) => {
    const gross = amounts[index] ?? 0n;
    return gross > 0n
      ? [
          {
            kind: "amount" as const,
            date,
            name: "請求残額",
            quantity: "1",
            unitPrice: String(gross),
            unit: "",
            taxCategoryCode: rate.taxCategoryCode,
          },
        ]
      : [];
  });
}

/** Locks the original documents before checking an existing draft's new amount. */
async function verifyDraftBilling(
  tx: Tx,
  invoice: Invoice,
  target: BillingAmounts & { lines: unknown },
) {
  const connection = await invoiceConnection(tx, invoice.id);
  await checkOrder(tx, connection, {
    id: invoice.id,
    docType: invoice.docType,
    lines: readLines(target.lines as Prisma.JsonValue).map((l) =>
      l.kind === "text" ? l : fromStoredLine(l),
    ),
  });
  if (invoice.docType !== "invoice") return;
  const links = await tx.invoiceSource.findMany({
    where: { invoiceId: invoice.id },
    orderBy: { position: "asc" },
  });
  const ids = invoice.sourceInvoiceId
    ? [invoice.sourceInvoiceId]
    : links.map((link) => link.sourceId);
  if (!ids.length) return;
  const sources = await lockInvoiceSources(tx, ids);
  await assertInvoiceBillingCapacity(
    tx,
    sources.map((source, index) => ({
      source,
      amount: links[index]?.basisAmount ?? source.total,
    })),
    target.total,
    invoice.id,
    target,
  );
}

/** 変換 (18 §8): 見積書 → 納品書 / 請求書, 納品書 → 請求書, from an issued source only. */
async function assertConvertible(tx: Tx, sourceId: string, docType: InvoiceDocType) {
  const field = "sourceInvoiceId";
  const [source] = await lockInvoiceSources(tx, [sourceId]);
  if (!source) throw new SettingsError("変換元の書類が見つかりません", { field });
  const from = INVOICE_DOC_TYPE_LABELS[source.docType];
  const to = INVOICE_DOC_TYPE_LABELS[docType];
  if (!INVOICE_CONVERSIONS[source.docType].includes(docType)) {
    throw new SettingsError(
      `${from}から${to}は作れません。見積書から納品書・請求書を、納品書から請求書を作れます`,
      { field },
    );
  }
  if (source.status === "draft") {
    throw new SettingsError(`変換元の${from}は下書きです。発行してから${to}を作ってください`, {
      field,
    });
  }
  if (!ISSUED_STATUSES.includes(source.status)) {
    throw new SettingsError(`変換元の${from}は無効です。発行済みの書類から作ってください`, {
      field,
    });
  }
  return source;
}

/** The partner of a document (or of a recurring invoice's template): it must exist and be active. */
export async function requireInvoicePartner(tx: Tx, partnerId: string): Promise<Partner> {
  const selected = await tx.partner.findUnique({
    where: { id: partnerId },
    include: { mergedInto: true },
  });
  if (!selected) {
    throw new SettingsError("取引先が見つかりません。一覧から選んでください", {
      field: "partnerId",
    });
  }
  const partner = selected.mergedInto ?? selected;
  if (!partner.isActive) {
    throw new SettingsError(
      `取引先「${partner.name}」は無効です。有効な取引先を選ぶか、設定 › 取引先 で有効にしてください`,
      { field: "partnerId" },
    );
  }
  return partner;
}

/** The form must be able to read the computed amounts back, including after rounding and tax. */
export function checkDraftAmounts(amounts: readonly bigint[]) {
  if (amounts.some((amount) => parseYenInput(String(amount), { allowNegative: true }) === null))
    throw new SettingsError("行の金額と合計は円の整数で 15 桁以内にしてください");
}

/**
 * The body of a draft: the partner (active), the revenue account and the segment (請求書 only,
 * defaulted), and the lines with their totals on the issue date's rules (18 §3).
 */
async function draftBody(
  tx: Tx,
  docType: InvoiceDocType,
  data: DraftFields,
  preservedSegmentId?: string | null,
  api = false,
) {
  const partner = await requireInvoicePartner(tx, data.partnerId);
  if (isSupplierDocument(docType) && partner.kind !== "vendor" && partner.kind !== "both") {
    throw new SettingsError("仕入先または両方の取引先を選んでください", { field: "partnerId" });
  }
  if (data.paymentMethod === "cash" && docType !== "purchase_order") {
    throw new SettingsError("発注書で現金を選べます", { field: "paymentMethod" });
  }
  if (docType !== "payment_notice" && data.dueDate && data.dueDate < data.issueDate) {
    throw new SettingsError("期限は発行日以後にしてください", { field: "dueDate" });
  }
  if (
    (docType === "purchase_order" || docType === "quote") &&
    data.deliveryDeadline &&
    data.deliveryDeadline < data.issueDate
  ) {
    throw new SettingsError("納品期限は発行日以後にしてください", { field: "deliveryDeadline" });
  }

  let revenueAccountId: string | null = null;
  let segmentId: string | null = null;
  if (docType === "invoice" && !data.advance) {
    const account = await resolveRevenueAccount(
      tx,
      data.revenueAccountId,
      partner.defaultAccountId,
    );
    revenueAccountId = account.id;
    segmentId =
      preservedSegmentId && data.segmentId === preservedSegmentId
        ? preservedSegmentId
        : await resolveSegment(tx, data.segmentId, [
            account.defaultSegmentId,
            partner.defaultSegmentId,
          ]);
  }
  // Throws naming the line (`lines.<n>.taxCategoryCode`) for a category without a rule.
  const lines: DraftDocumentLine[] = data.lines.map((line) =>
    line.kind === "text"
      ? { kind: "text", date: line.date, name: line.name }
      : { ...line, kind: "amount" },
  );
  const amountLines = lines.filter((line): line is DraftLine => line.kind === "amount");
  if (docType !== "invoice" && data.revenueDate)
    throw new SettingsError("売上の計上日は請求書に指定してください", { field: "revenueDate" });
  const revenueDate = data.revenueDate === data.issueDate ? null : (data.revenueDate ?? null);
  const invoiceRounding =
    partner.invoiceRounding ?? (await loadBillingSettings(tx)).invoiceRounding;
  const totals = data.advance
    ? advanceTotals(amountLines, lines.length)
    : computeInvoiceTotals(amountInputs(amountLines), {
        rounding: invoiceRounding,
        revenueDate,
        pricesIncludeTax: data.pricesIncludeTax,
        issueDate: data.issueDate,
        taxRules: await loadTaxRules(tx),
      });
  checkDraftAmounts([
    ...totals.lineAmounts,
    totals.total,
    ...totals.rates.flatMap((rate) => [rate.amountExclusive, rate.amountInclusive, rate.taxAmount]),
  ]);
  return {
    ...(docType === "purchase_order"
      ? {
          supplierDetails: json({
            kind: "order",
            deliveryDeadline: data.deliveryDeadline ?? null,
            deliveryPlace: data.deliveryPlace ?? null,
          }),
        }
      : {}),
    partnerId: partner.id,
    recipientContactName:
      data.recipientContactName === undefined ? partner.contactName : data.recipientContactName,
    recipientHonorific:
      data.recipientHonorific ??
      partnerHonorific(
        partner.recipientHonorific,
        partner.isIndividual === true || !!partner.contactName,
      ),
    title: data.title,
    issueDate: toDbDate(data.issueDate),
    revenueDate: revenueDate ? toDbDate(revenueDate) : null,
    invoiceRounding,
    dueDate: docType === "delivery" || data.dueDate === null ? null : toDbDate(data.dueDate),
    pricesIncludeTax: data.advance || data.pricesIncludeTax,
    note: data.note,
    deliveryDate: data.deliveryDate ? toDbDate(data.deliveryDate) : null,
    deliveryDeadline: data.deliveryDeadline ? toDbDate(data.deliveryDeadline) : null,
    deliveryPlace: data.deliveryPlace ?? null,
    paymentMethods:
      docType === "invoice" ? await resolveInvoicePaymentMethods(tx, data.paymentMethods, api) : [],
    paymentMethod: data.paymentMethod ?? null,
    issuerContactName: data.issuerContactName ?? null,
    internalMemo: data.internalMemo ?? null,
    revenueAccountId,
    segmentId,
    advance: data.advance ?? false,
    advances: await draftAdvances(tx, docType, data, totals.total),
    ...totalsColumns(lines, totals),
    ...(data.advance
      ? { lines: json([{ kind: "amount", name: lines[0]!.name, amount: String(totals.total) }]) }
      : {}),
  };
}

/**
 * 新規 / 変換 / 複製 (18 §8): saves a draft (no number yet: the placeholder `<接頭辞>-draft-<id>`).
 * A conversion (`sourceInvoiceId`) must come from an issued 見積書 / 納品書 of a type it converts to.
 */
export async function createInvoiceDraft(
  db: Db,
  input: InvoiceDraftInput,
  options: ActorOptions & { api?: boolean; copiedFrom?: string },
): Promise<InvoiceRecord> {
  const data = invoiceDraftSchema.parse(input);
  if (data.docType === "payment_notice")
    throw new SettingsError("支払予定から支払通知書を作ってください");

  return runInTransaction(db, async (tx) => {
    const copy = options.copiedFrom
      ? await tx.invoice.findUnique({
          where: { id: options.copiedFrom },
          include: { consolidationSources: true },
        })
      : null;
    const reissue = copy?.status === "void" && copy.docType === data.docType;
    if (copy && !reissue) {
      data.advances = [];
      data.dealOrderId = null;
      data.lines = data.lines.map((line) =>
        line.kind === "amount" ? { ...line, orderLineId: undefined } : line,
      );
    }
    if (reissue) data.dealOrderId = copy.dealOrderId;
    const links =
      reissue && data.lines.some((line) => line.kind === "amount" && line.orderLineId)
        ? copy.consolidationSources
        : [];
    const connection = {
      orderId: data.dealOrderId ?? null,
      sourceIds: data.sourceInvoiceId ? [data.sourceInvoiceId] : links.map((l) => l.sourceId),
    };
    await orderHook()?.lock(tx, connection);
    if (data.sourceInvoiceId) {
      const source = await assertConvertible(tx, data.sourceInvoiceId, data.docType);
      if (data.dealOrderId && data.dealOrderId !== source.dealOrderId)
        throw new SettingsError("受注を選び直してください");
      data.dealOrderId = source.dealOrderId;
    }
    const note =
      input.note === undefined && !data.sourceInvoiceId
        ? ((await listDocumentPresets(tx))[data.docType]?.note ?? null)
        : data.note;
    if (links.length) await lockInvoiceSources(tx, connection.sourceIds);
    const row = await insertInvoiceDraft(
      tx,
      { ...data, note },
      options,
      null,
      undefined,
      connection.sourceIds,
    );
    if (links.length)
      await tx.invoiceSource.createMany({
        data: links.map((link) => ({ ...link, invoiceId: row.id })),
      });
    return row;
  });
}

/** The original stays in force until this draft is issued. Serialize creation on its row. */
export async function createQuoteRevisionDraft(
  db: Db,
  sourceId: string,
  input: InvoiceDraftUpdateInput,
  options: ActorOptions,
): Promise<InvoiceRecord> {
  const data = invoiceDraftUpdateSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const source = await lockInvoice(tx, sourceId);
    if (!canReviseQuote(source))
      throw new SettingsError("発行済み・送付済みの見積書を選んでください");
    const existing = await tx.invoice.findFirst({
      where: { ...QUOTE_REVISION_DRAFT, sourceInvoiceId: source.id },
      select: { id: true },
    });
    if (existing)
      throw new SettingsError("修正版の下書きがあります。元の見積書から編集し直してください");
    return insertInvoiceDraft(
      tx,
      { ...data, docType: "quote", sourceInvoiceId: source.id },
      options,
    );
  });
}

/**
 * Internal (定期請求, 18 §14.3): saves a parsed draft in the caller's transaction with the checks and
 * the audit log (`invoice.create`) of `createInvoiceDraft`. `recurring` ties an invoice to the
 * recurring invoice and the month it was made for (the row in the audit log has both); the partial
 * unique index refuses a second invoice of the month. A copy never passes it (18 §14.2).
 */
export async function insertInvoiceDraft(
  tx: Tx,
  data: ParsedInvoiceDraft,
  options: ActorOptions & { fillMissingDueDate?: boolean; api?: boolean },
  recurring: { recurringInvoiceId: string; recurringMonth: RecurringMonth } | null = null,
  supplierNotice?: Extract<SupplierDetails, { kind: "notice" }>,
  sourceIds: string[] = data.sourceInvoiceId ? [data.sourceInvoiceId] : [],
): Promise<InvoiceRecord> {
  if (data.advance && (sourceIds.length || data.dealOrderId || recurring))
    throw new SettingsError("前受金の請求書は単独で作成してください");
  await checkOrder(
    tx,
    { orderId: data.dealOrderId ?? null, sourceIds },
    { docType: data.docType, lines: data.lines },
  );
  let revenueDate = data.revenueDate;
  let dueDate = data.dueDate;
  if (data.docType === "invoice") {
    if (data.sourceInvoiceId) {
      const source = await tx.invoice.findUnique({ where: { id: data.sourceInvoiceId } });
      if (source && !data.paymentMethods) {
        const inherited = source.paymentMethods.length
          ? source.paymentMethods
          : source.docType === "quote" && source.paymentMethod
            ? [source.paymentMethod]
            : undefined;
        if (inherited)
          data = { ...data, paymentMethods: invoicePaymentMethodsSchema.parse(inherited) };
      }
      if (source?.docType === "delivery" && revenueDate === undefined)
        revenueDate = fromDbDate(source.deliveryDate ?? source.issueDate);
    }
    if (dueDate === null && options.fillMissingDueDate) {
      const partner = await requireInvoicePartner(tx, data.partnerId);
      dueDate = defaultDueDate(
        "invoice",
        revenueDate ?? data.issueDate,
        billingTerms(partner, await loadBillingSettings(tx)),
      );
    }
  }
  const body = await draftBody(
    tx,
    data.docType,
    { ...data, revenueDate, dueDate },
    undefined,
    options.api,
  );
  if (data.docType === "invoice" && data.sourceInvoiceId) {
    const [source] = await lockInvoiceSources(tx, [data.sourceInvoiceId]);
    if (source)
      await assertInvoiceBillingCapacity(tx, [{ source, amount: source.total }], body.total);
  }
  const id = newId();
  const row = await tx.invoice.create({
    data: {
      id,
      docType: data.docType,
      number: draftInvoiceNumber(data.docType, id),
      status: "draft",
      sourceInvoiceId: data.sourceInvoiceId,
      dealOrderId: data.dealOrderId,
      ...(recurring ?? {}),
      ...body,
      ...(supplierNotice ? { supplierDetails: json(supplierNotice) } : {}),
    },
  });
  await appendAuditLog(tx, {
    actor: options.actor,
    action: "invoice.create",
    entity: "invoice",
    entityId: id,
    after: row,
  });
  return toRecord(row);
}

function assertDraft(row: Invoice, notDraft: { issued: string; void: string }): void {
  if (row.status === "draft") return;
  throw new SettingsError(row.status === "void" ? notDraft.void : notDraft.issued);
}

const BODY_KEYS = [
  "advance",
  "advances",
  "partnerId",
  "recipientContactName",
  "recipientHonorific",
  "title",
  "issueDate",
  "revenueDate",
  "invoiceRounding",
  "dueDate",
  "deliveryDate",
  "deliveryDeadline",
  "deliveryPlace",
  "pricesIncludeTax",
  "note",
  "paymentMethod",
  "paymentMethods",
  "issuerContactName",
  "internalMemo",
  "revenueAccountId",
  "segmentId",
  "lines",
  "subtotalByRate",
  "taxByRate",
  "total",
] as const;

/**
 * 編集 of a draft (18 §8): the body is rewritten and its totals recomputed. The type and the
 * conversion source never change. An issued document is never edited (void it and copy it).
 */
export async function updateInvoiceDraft(
  db: Db,
  id: string,
  input: InvoiceDraftUpdateInput,
  options: ActorOptions & { api?: boolean },
): Promise<InvoiceRecord> {
  const data = invoiceDraftUpdateSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const current = await lockInvoiceForWrite(tx, id);
    assertDraft(current, { issued: ISSUED_NOT_EDITABLE, void: VOID_NOT_EDITABLE });
    await assertInvoiceApprovalEditable(tx, id);
    if (current.docType === "payment_notice") {
      if (data.partnerId !== current.partnerId)
        throw new SettingsError("支払通知書の取引先は支払予定の取引先を使います", {
          field: "partnerId",
        });
      const gross = data.lines.filter((line) => line.kind === "amount");
      if (
        gross.length !== 1 ||
        gross[0]?.taxCategoryCode !== "sales_out" ||
        gross[0].unitPrice !== current.total ||
        gross[0].quantity !== 100n
      ) {
        throw new SettingsError("支払額は元の支払予定を使います", { field: "lines" });
      }
    }
    const body = await draftBody(
      tx,
      current.docType,
      {
        ...data,
        advance: current.advance,
        advances:
          data.advances ??
          readAdvances(current.advances).map((a) => ({ ...a, amount: BigInt(a.amount) })),
        revenueDate:
          data.revenueDate === undefined ? fromDbDateOrNull(current.revenueDate) : data.revenueDate,
        deliveryDate:
          data.deliveryDate === undefined
            ? fromDbDateOrNull(current.deliveryDate)
            : data.deliveryDate,
        deliveryDeadline:
          data.deliveryDeadline === undefined
            ? fromDbDateOrNull(current.deliveryDeadline)
            : data.deliveryDeadline,
        deliveryPlace:
          data.deliveryPlace === undefined ? current.deliveryPlace : data.deliveryPlace,
        recipientContactName:
          data.recipientContactName === undefined && data.partnerId === current.partnerId
            ? current.recipientContactName
            : data.recipientContactName,
        recipientHonorific:
          data.recipientHonorific ??
          (current.recipientHonorific === "individual" || current.recipientHonorific === "none"
            ? current.recipientHonorific
            : "company"),
        paymentMethods:
          data.paymentMethods ??
          (current.paymentMethods.length ? current.paymentMethods : undefined),
        paymentMethod:
          data.paymentMethod === undefined
            ? invoicePaymentMethod(current.paymentMethod)
            : data.paymentMethod,
        issuerContactName:
          data.issuerContactName === undefined ? current.issuerContactName : data.issuerContactName,
        internalMemo: data.internalMemo === undefined ? current.internalMemo : data.internalMemo,
      },
      current.segmentId,
      options.api,
    );
    if (!current.advance) await verifyDraftBilling(tx, current, body);
    const keys = "supplierDetails" in body ? [...BODY_KEYS, "supplierDetails"] : BODY_KEYS;
    const pick = (row: Record<string, unknown>) =>
      Object.fromEntries(keys.map((key) => [key, row[key] === Prisma.DbNull ? null : row[key]]));
    if (stableJson(pick(current)) === stableJson(pick(body))) return toRecord(current);
    const row = await tx.invoice.update({ where: { id }, data: body });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "invoice.update",
      entity: "invoice",
      entityId: id,
      before: current,
      after: row,
    });
    return toRecord(row);
  });
}

/** 破棄 (18 §1): a draft becomes void (logical deletion); it leaves the default list. */
export async function discardInvoiceDraft(
  db: Db,
  id: string,
  options: ActorOptions,
): Promise<InvoiceRecord> {
  return runInTransaction(db, async (tx) => {
    const current = await lockInvoice(tx, id);
    assertDraft(current, {
      issued: "破棄できるのは下書きだけです。発行済みの書類は無効にします",
      void: "この下書きはすでに破棄しています。画面を読み込み直してください",
    });
    await assertInvoiceApprovalEditable(tx, id);
    const row = await tx.invoice.update({
      where: { id },
      data: { status: "void", voidedAt: new Date(), voidReason: DISCARD_REASON },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "invoice.discard",
      entity: "invoice",
      entityId: id,
      before: { status: current.status },
      after: { status: row.status, voidedAt: row.voidedAt, voidReason: row.voidReason },
    });
    return toRecord(row);
  });
}

// ---------------------------------------------------------------------------
// Writes: 発行 (18 §1, §2, §4, §5.1)
// ---------------------------------------------------------------------------

/** A ledger error of the issue → the form field: the issue date, the segment, the account. */
function issueField(
  entry: JournalEntryInput | undefined,
  revenueAccountId: string | null,
  issueDate: CalendarDate,
) {
  return (item: LedgerError): string | undefined => {
    if (DATE_CODES.has(item.code))
      return entry?.entryDate === issueDate ? "issueDate" : "revenueDate";
    if (item.code === "SEGMENT_REQUIRED") return "segmentId";
    if (ACCOUNT_CODES.has(item.code)) {
      const line = item.lineIndex === undefined ? undefined : entry?.lines[item.lineIndex];
      if (item.field === "revenueAccountId" || line?.accountId === revenueAccountId) {
        return "revenueAccountId";
      }
    }
    return item.field;
  };
}

/**
 * 発行 (18 §1): a draft gets its number (`INV-2026-0001`: the highest of the type and fiscal year,
 * void ones included, + 1, under the type's advisory lock), the totals recomputed on the issue date's
 * rules, the copies of the issuer and the recipient, and for an invoice the 売掛金 / 売上 entry
 * (`sourceKind = invoice`). Refused while the checklist has an error (18 §4); ledger errors name the
 * issue date, the segment or the revenue account.
 */
export async function issueInvoice(
  db: Db,
  id: string,
  options: ActorOptions & { api?: boolean; reviewToken?: string; approvalId?: string },
): Promise<InvoiceRecord> {
  return runInTransaction(db, async (tx) => {
    const current = await lockInvoiceForWrite(tx, id);
    assertDraft(current, {
      issued: "この書類は発行済みです。画面を読み込み直してください",
      void: "無効の書類は発行できません。複製して新しい下書きから発行します",
    });
    await assertInvoiceApprovalForIssue(tx, id, options.approvalId);
    const docType = current.docType;
    const revisionSource =
      docType === "quote" && current.sourceInvoiceId
        ? (await lockInvoiceSources(tx, [current.sourceInvoiceId]))[0]
        : null;
    if (revisionSource && !canReviseQuote(revisionSource))
      throw new SettingsError(QUOTE_REVISION_BLOCKED);
    if (
      revisionSource?.mailAttemptStatus === "processing" ||
      revisionSource?.mailAttemptStatus === "uncertain"
    ) {
      throw new SettingsError("元の見積書のメールの送付結果を確認してから発行してください");
    }
    const issueDate = fromDbDate(current.issueDate);
    await lockNumbering(tx, docType);
    const revenueDate = fromDbDateOrNull(current.revenueDate);
    const postingDate = revenueDate ?? issueDate;
    const postingFirst = postingDate < issueDate;
    // Lock both years in calendar order when the dates straddle a year end.
    const firstYear = await lockFiscalYearFor(
      tx,
      postingFirst ? postingDate : issueDate,
      postingFirst ? "revenueDate" : "issueDate",
    );
    const lastDate = postingFirst ? issueDate : postingDate;
    const lastYear =
      lastDate > fromDbDate(firstYear.endDate)
        ? await lockFiscalYearFor(tx, lastDate, postingFirst ? "issueDate" : "revenueDate")
        : firstYear;
    const numberYear = postingFirst ? lastYear : firstYear;
    const fiscalYear = postingFirst ? firstYear : lastYear;
    assertApprovalIssuePeriod(
      fiscalYear,
      current.revenueDate ?? current.issueDate,
      options.approvalId,
      docType === "invoice" && !current.advance,
    );

    const storedLines = readLines(current.lines);
    const lines: DraftDocumentLine[] = current.advance
      ? []
      : storedLines.map((line) =>
          line.kind === "text"
            ? { kind: "text", date: line.date, name: line.name }
            : fromStoredLine(line),
        );
    const amountLines = lines.filter((line): line is DraftLine => line.kind === "amount");
    if (docType === "invoice" && !current.advance && amountLines.length === 0) {
      throw new SettingsError("請求書の発行には金額のある行を 1 行以上入れてください", {
        field: "lines",
      });
    }
    const company = await loadIssuer(tx);
    const selected = await tx.partner.findUniqueOrThrow({
      where: { id: current.partnerId },
      include: { mergedInto: true },
    });
    const partner = selected.mergedInto ?? selected;
    // An approved draft keeps the amounts its approver saw, whatever the settings are by now.
    const invoiceRounding = options.approvalId
      ? current.invoiceRounding
      : (partner.invoiceRounding ?? (await loadBillingSettings(tx)).invoiceRounding);
    const totals = current.advance
      ? storedTotals(current)
      : computeInvoiceTotals(amountInputs(amountLines), {
          revenueDate,
          rounding: invoiceRounding,
          pricesIncludeTax: current.pricesIncludeTax,
          issueDate,
          taxRules: await loadTaxRules(tx),
        });
    if (!current.advance)
      await verifyDraftBilling(tx, current, {
        ...totalsColumns(lines, totals),
        pricesIncludeTax: current.pricesIncludeTax,
      });
    if (revisionSource) {
      const capacity = (await loadBillingCapacity(tx, [revisionSource])).get(revisionSource.id);
      if (capacity && totals.total < capacity.billed) {
        throw new SettingsError("改訂した見積額が請求済みの額を下回っています", { field: "lines" });
      }
    }
    const checklist = invoiceChecklist({
      advance: current.advance,
      issuer: company,
      issueDate,
      recipientName: partner.legalName ?? partner.name,
      recipientHonorific:
        current.recipientHonorific === "individual" || current.recipientHonorific === "none"
          ? current.recipientHonorific
          : "company",
      lines: (current.advance ? storedLines : lines).map((line) => ({
        name: line.name,
        date: line.date,
        taxCategoryCode: line.kind === "amount" ? line.taxCategoryCode : "",
      })),
      totals,
    });
    if (!checklist.ready || !company) {
      throw new SettingsError(
        checklist.items
          .filter((item) => item.state === "error")
          .map((item) => item.detail)
          .join(" / "),
      );
    }

    let stripeAccountLinkId: string | null = null;
    const cardDue = cardAmountOf({ total: totals.total, advances: current.advances });
    if (docType === "invoice" && current.paymentMethods.includes("card") && cardDue !== null) {
      await lockSettings(tx, "company");
      const settings = await invoicePaymentSettings(tx, options.api);
      const problem = cardAmountProblem(cardDue) ?? settings.reason;
      if (problem) throw new SettingsError(problem, { field: "paymentMethods" });
      stripeAccountLinkId = settings.stripeAccountLinkId;
    }
    const qualified = checklist.qualified;
    const issuerSnapshot: InvoiceIssuerSnapshot = {
      name: company.name,
      address: company.address,
      buildingName: company.buildingName,
      sealImage: company.sealImage,
      logoImage: company.logoImage,
      representative: company.representative,
      contactName: current.issuerContactName,
      invoiceRegistrationNumber: qualified ? company.invoiceRegistrationNumber : null,
      invoiceRegisteredOn: qualified ? company.invoiceRegisteredOn : null,
      qualified,
      bankAccount: docType === "invoice" ? company.bankAccount : null,
    };
    const recipientSnapshot: InvoiceRecipientSnapshot = {
      name: partner.legalName ?? partner.name,
      address: partner.address,
      contactName: current.recipientContactName,
      honorific: current.recipientHonorific as "company" | "individual" | "none",
    };

    const calculated = current.advance
      ? {
          lines: json(current.lines),
          subtotalByRate: json(current.subtotalByRate),
          taxByRate: json(current.taxByRate),
          total: current.total,
        }
      : totalsColumns(lines, totals);
    if (
      options.reviewToken &&
      options.reviewToken !==
        draftReviewToken(
          current,
          issuerSnapshot,
          { ...recipientSnapshot, email: partner.email, partnerIsActive: partner.isActive },
          { ...calculated, invoiceRounding },
        )
    ) {
      throw new SettingsError(
        "確認した内容が変わりました。下書きを開き直して発行内容を確認してください",
      );
    }

    const number = await nextNumber(tx, docType, numberYear);
    let journalEntryId: string | null = null;
    let revenueAccountId = current.revenueAccountId;
    if (docType === "invoice" && !current.advance) {
      revenueAccountId ??= (await resolveRevenueAccount(tx, null, partner.defaultAccountId)).id;
      let entry: JournalEntryInput | undefined;
      try {
        entry = buildInvoiceIssueEntry(
          {
            invoiceId: id,
            number,
            issueDate,
            revenueDate,
            partnerId: partner.id,
            partnerName: partner.name,
            title: current.title,
            revenueAccountId,
            segmentId: current.segmentId,
            totals,
          },
          await loadSimpleEntryContext(tx, fiscalYear),
        );
        const posted = await postJournalEntryInTransaction(
          tx,
          { ...entry, fiscalYearId: fiscalYear.id },
          options,
        );
        journalEntryId = posted.id;
      } catch (error) {
        if (error instanceof LedgerValidationError) {
          throw withLedgerFields(error, issueField(entry, revenueAccountId, issueDate));
        }
        throw error;
      }
    }

    let row: Invoice;
    try {
      row = await tx.invoice.update({
        where: { id },
        data: {
          status: "issued",
          partnerId: partner.id,
          number,
          issuedAt: new Date(),
          ...(docType === "delivery"
            ? { deliveryDate: current.deliveryDate ?? current.issueDate }
            : {}),
          issuerSnapshot: json(issuerSnapshot),
          recipientSnapshot: json(recipientSnapshot),
          journalEntryId,
          revenueAccountId,
          invoiceRounding,
          // Nothing is left to pay, so there is no page to offer (18 §22.4).
          ...(cardDue === null
            ? { paymentMethods: current.paymentMethods.filter((method) => method !== "card") }
            : {}),
          ...calculated,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new SettingsError(
          `番号 ${number} は別の書類に付いています。画面を読み込み直して、もう一度発行してください`,
        );
      }
      throw error;
    }
    if (stripeAccountLinkId && cardDue !== null)
      await initializeInvoiceCardLink(tx, row, stripeAccountLinkId, cardDue);
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "invoice.issue",
      entity: "invoice",
      entityId: id,
      before: {
        status: current.status,
        docType,
        paymentMethods: current.paymentMethods,
        partnerId: current.partnerId,
        issueDate,
        revenueDate,
        dueDate: fromDbDateOrNull(current.dueDate),
        title: current.title,
        total: current.total,
      },
      after: {
        number,
        status: row.status,
        issuedAt: row.issuedAt,
        journalEntryId,
        revenueDate,
        invoiceRounding,
        total: row.total,
        issuerSnapshot: issuerAuditSnapshot(issuerSnapshot),
        recipientSnapshot,
        ...(revisionSource ? { revisionSourceId: revisionSource.id } : {}),
      },
    });
    if (revisionSource) {
      await voidInvoice(tx, revisionSource.id, { reason: `修正版 ${number} を発行` }, options);
    }
    for (const selection of readAdvances(row.advances)) {
      row = await settleAdvance(
        tx,
        row,
        {
          kind: "advance",
          advanceInvoiceId: selection.invoiceId,
          amount: BigInt(selection.amount),
          printed: true,
        },
        options,
      );
    }
    return toRecord(row);
  });
}

// ---------------------------------------------------------------------------
// Writes: 送付・無効 (18 §1, §5.3)
// ---------------------------------------------------------------------------

/**
 * 送付済みにする (18 §1): 発行済み → 送付済み with the date and the destination. A sent document
 * records the new sending (再送); a paid one records it only when it had none, and stays paid.
 */
export async function markInvoiceSent(
  db: Db,
  id: string,
  input: InvoiceSendInput,
  options: ActorOptions & { onlyUnsent?: boolean },
): Promise<InvoiceRecord> {
  const data = invoiceSendSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const current = await lockInvoice(tx, id);
    if (current.mailAttemptStatus === "processing" || current.mailAttemptStatus === "uncertain") {
      throw new SettingsError("メールの送付結果を先に確認してください");
    }
    if (options.onlyUnsent && current.sentAt !== null && current.status !== "void") {
      return toRecord(current);
    }
    await assertNoDocumentMailSchedule(tx, { invoiceId: id });
    return toRecord(await recordInvoiceSending(tx, current, data, options));
  });
}

export async function undoManualInvoiceSending(db: Db, id: string, options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    const current = await lockInvoice(tx, id);
    if (current.status !== "sent" && current.status !== "paid") {
      throw new SettingsError("送付済みの書類を選んでください");
    }
    if (!current.sentAt || current.sentTo || current.mailAttemptStatus !== null) {
      throw new SettingsError("郵送・手渡しの送付記録を選んでください");
    }
    await assertNoDocumentMailSchedule(tx, { invoiceId: id });
    const row = await tx.invoice.update({
      where: { id },
      data: { status: current.status === "paid" ? "paid" : "issued", sentAt: null, sentTo: null },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "invoice.unsend",
      entity: "invoice",
      entityId: id,
      before: { status: current.status, sentAt: current.sentAt },
      after: { status: row.status, sentAt: row.sentAt },
    });
  });
}

export async function recordInvoiceSending(
  tx: Tx,
  current: Invoice,
  data: {
    sentTo: string | null;
    mailSubject: string | null;
    cc?: string[];
    attachments?: string[];
  },
  options: ActorOptions & { completeMailAttempt?: true },
) {
  if (current.status === "draft") {
    throw new SettingsError("下書きは送付済みにできません。先に発行してください");
  }
  if (current.status === "void") throw new SettingsError("無効の書類は送付済みにできません");
  if (
    current.status === "paid" &&
    current.sentAt !== null &&
    data.mailSubject === null &&
    !options.completeMailAttempt
  ) {
    throw new SettingsError("送付の記録があります。画面を読み込み直してください");
  }
  const row = await tx.invoice.update({
    where: { id: current.id },
    data: {
      status: current.status === "issued" ? "sent" : current.status,
      sentAt: new Date(),
      sentTo: data.sentTo,
      ...(options.completeMailAttempt
        ? { mailAttemptStatus: "succeeded", mailAttemptError: null }
        : {}),
    },
  });
  await appendAuditLog(tx, {
    actor: options.actor,
    action: "invoice.send",
    entity: "invoice",
    entityId: current.id,
    before: { status: current.status, sentAt: current.sentAt, sentTo: current.sentTo },
    after: {
      status: row.status,
      sentAt: row.sentAt,
      sentTo: row.sentTo,
      ...(data.mailSubject === null ? {} : { mailSubject: data.mailSubject }),
      ...(data.attachments?.length ? { attachments: data.attachments } : {}),
      ...(data.cc?.length ? { cc: data.cc } : {}),
      ...(options.completeMailAttempt
        ? { attemptKey: current.mailAttemptKey, attemptStatus: "succeeded" }
        : {}),
    },
  });
  return row;
}

/**
 * 入金の取消 and 無効 are refused while a receipt is in force (18 §15.1). The invoice's row is locked
 * by the caller, and a receipt is only issued or voided under that lock, so the check holds.
 */
async function assertNoReceiptInForce(tx: Tx, invoiceId: string): Promise<void> {
  const receipt = await tx.receipt.findFirst({
    where: { invoiceId, voidedAt: null },
    select: { number: true },
  });
  if (receipt) throw new SettingsError(receiptInForceMessage(receipt.number));
}

/** The reversal of an entry that was already voided elsewhere (e.g. on the transaction screen). */
async function existingReversal(
  tx: Tx,
  entryId: string,
): Promise<{ voided: boolean; reversalId: string | null }> {
  const entry = await tx.journalEntry.findUnique({
    where: { id: entryId },
    select: { status: true, reversal: { select: { id: true } } },
  });
  return { voided: entry?.status === "voided", reversalId: entry?.reversal?.id ?? null };
}

/**
 * 無効にする (18 §1, §5.3): an issued (or sent) document becomes void; its number stays. An
 * invoice's 売掛金 / 売上 entry is reversed (`voidJournalEntryWithOpenDate`: dated on the first open
 * day when its month is closed). Refused while a payment is in force.
 */
export async function voidInvoice(
  db: Db,
  id: string,
  input: InvoiceVoidInput,
  options: ActorOptions,
): Promise<InvoiceRecord> {
  const data = invoiceVoidSchema.parse(input);
  const change = runInTransaction(db, async (tx) => {
    const current = await lockInvoiceForWrite(tx, id);
    if (current.status === "draft") {
      throw new SettingsError("下書きは無効にできません。破棄してください");
    }
    if (current.status === "void") {
      throw new SettingsError("この書類はすでに無効です。画面を読み込み直してください");
    }
    if (current.mailAttemptStatus === "processing" || current.mailAttemptStatus === "uncertain") {
      throw new SettingsError("メールの送付結果を確認してから無効にしてください");
    }
    await assertNoDocumentMailSchedule(tx, { invoiceId: id });
    await assertNoReceiptInForce(tx, id);
    const payments = readPayments(current.payments);
    const inForce = payments.filter((payment) => !payment.cancelledAt);
    if (inForce.some((p) => p.kind !== "advance" || !p.printed)) {
      throw new SettingsError("入金が残っています。先に入金を取り消してください");
    }
    for (const payment of inForce) {
      const { reversal } = await voidJournalEntryWithOpenDate(tx, payment.journalEntryId, data, {
        ...options,
        owner: "invoice",
      });
      Object.assign(payment, {
        cancelledAt: new Date().toISOString(),
        cancelReason: data.reason,
        reversalEntryId: reversal.id,
      });
    }
    let reversalEntryId: string | null = null;
    if (current.journalEntryId) {
      const existing = await existingReversal(tx, current.journalEntryId);
      if (existing.voided) {
        reversalEntryId = existing.reversalId;
      } else {
        const { reversal } = await voidJournalEntryWithOpenDate(
          tx,
          current.journalEntryId,
          { reason: data.reason },
          { ...options, owner: "invoice" },
        );
        reversalEntryId = reversal.id;
      }
    }
    const row = await tx.invoice.update({
      where: { id },
      data: {
        status: "void",
        voidedAt: new Date(),
        voidReason: data.reason,
        ...(inForce.length ? { payments: json(payments) } : {}),
      },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "invoice.void",
      entity: "invoice",
      entityId: id,
      before: { status: current.status, journalEntryId: current.journalEntryId },
      after: {
        status: row.status,
        voidedAt: row.voidedAt,
        voidReason: row.voidReason,
        reversalEntryId,
        ...(inForce.length ? { payments: inForce } : {}),
      },
      reason: data.reason,
    });
    return toRecord(row);
  });
  return afterInvoiceChange(db, id, options, change);
}

// ---------------------------------------------------------------------------
// Writes: 入金 and its cancellation (18 §5.2)
// ---------------------------------------------------------------------------

/** A ledger error of a payment → the form field. */
function paymentField(entry: JournalEntryInput | undefined) {
  return (item: LedgerError): string | undefined => {
    if (DATE_CODES.has(item.code)) return "paidOn";
    if (item.field) return item.field;
    if (item.code === "SEGMENT_REQUIRED") return "fee";
    if (ACCOUNT_CODES.has(item.code) && item.lineIndex === 0 && entry) return "walletId";
    return undefined;
  };
}

/**
 * 入金の登録 (18 §5.2): 口座 / 売掛金 (+ 支払手数料 for the fee the customer deducted) on the
 * payment date, `sourceKind = invoice`. The amount and the fee together are at most the balance; a
 * partial payment only lowers it, and the invoice is paid when it reaches 0. A statement line
 * (`walletTransactionId`, `pending`, a deposit of the chosen wallet) gives the date, the wallet and
 * the amount, and becomes `registered` with the entry.
 */
export async function recordInvoicePayment(
  db: Db,
  id: string,
  input: InvoicePaymentInput,
  options: ActorOptions,
): Promise<InvoiceRecord> {
  const data = invoicePaymentSchema.parse(input);
  const change = runInTransaction(db, async (tx) => {
    // The payer name is saved after posting; take its lock first, in the order carried trades use.
    if (data.walletTransactionId) await lockSettings(tx, "partners");
    const current = await lockInvoice(tx, id);
    await assertInvoicePayable(tx, current);
    let { paidOn, walletId, amount } = data;
    const fee = data.fee;
    let statementLineId: string | null = null;
    if (data.walletTransactionId) {
      const field = "walletTransactionId";
      const line = await lockWalletTransaction(tx, data.walletTransactionId);
      if (!line) {
        throw new SettingsError("明細が見つかりません。画面を読み込み直してください", { field });
      }
      if (line.status !== "pending") {
        throw new SettingsError(
          "この明細は処理済みです。別の明細を選ぶか、手入力で登録してください",
          { field },
        );
      }
      if (line.amount <= 0n) {
        throw new SettingsError("この明細は出金です。入金の明細を選んでください", { field });
      }
      if (line.walletId !== data.walletId) {
        throw new SettingsError("口座が明細の口座と違います。明細の口座を選んでください", {
          field: "walletId",
        });
      }
      paidOn = fromDbDate(line.txnDate);
      walletId = line.walletId;
      amount = line.amount;
      statementLineId = line.id;
    }

    const result = await postInvoicePaymentInTransaction(
      tx,
      current,
      {
        paidOn,
        walletId,
        amount,
        fee,
        statementLineId,
      },
      options,
    );
    if (statementLineId) {
      await requireStatements().settleWalletTransactionWithEntry(
        tx,
        statementLineId,
        result.journalEntryId,
        options,
      );
      const line = await tx.walletTransaction.findUniqueOrThrow({
        where: { id: statementLineId },
        select: { counterpartyRaw: true, descriptionRaw: true },
      });
      const remembered = await rememberPayerName(
        tx,
        current.partnerId,
        statementPayerName({
          counterparty: line.counterpartyRaw,
          description: line.descriptionRaw,
        }),
        options.actor,
      );
      return { ...result.invoice, remembered };
    }
    return result.invoice;
  });
  return afterInvoiceChange(db, id, options, change);
}

export async function assertInvoicePayable(tx: Tx, current: Invoice): Promise<void> {
  if (current.docType !== "invoice") {
    throw new SettingsError("入金を登録できるのは請求書だけです");
  }
  switch (current.status) {
    case "draft":
      throw new SettingsError("下書きには入金を登録できません。先に発行してください");
    case "void":
      throw new SettingsError("無効の書類には入金を登録できません");
    case "paid":
      throw new SettingsError("入金済みのため残高はありません。画面を読み込み直してください");
    case "issued":
    case "sent":
      break;
  }
  if (current.journalEntryId) {
    const receivable = await tx.journalEntry.findUnique({
      where: { id: current.journalEntryId },
      select: { no: true, status: true },
    });
    if (receivable?.status === "voided") {
      throw new SettingsError(voidedReceivableMessage(receivable.no));
    }
  }
}

export interface AdvanceSelection {
  invoiceId: string;
  number: string;
  name: string;
  amount: string;
}

function readAdvances(value: Prisma.JsonValue | null): AdvanceSelection[] {
  return Array.isArray(value) ? (value as unknown as AdvanceSelection[]) : [];
}

function advanceTotals(lines: DraftLine[], count: number): InvoiceTotals {
  const line = lines[0];
  if (
    count !== 1 ||
    !line ||
    line.quantity !== 100n ||
    typeof line.unitPrice !== "bigint" ||
    line.unitPrice <= 0n ||
    line.orderLineId
  )
    throw new SettingsError("前受金の内容と税込金額を1行で入力してください", { field: "lines" });
  return {
    pricesIncludeTax: true,
    lineAmounts: [line.unitPrice],
    rates: [],
    amountExclusive: 0n,
    taxTotal: 0n,
    total: line.unitPrice,
  };
}

async function canonicalPartner(db: Db, id: string) {
  const partner = await db.partner.findUniqueOrThrow({
    where: { id },
    select: { mergedIntoId: true },
  });
  return partner.mergedIntoId ?? id;
}

async function draftAdvances(tx: Tx, docType: InvoiceDocType, data: DraftFields, total: Money) {
  const selections = data.advances ?? [];
  if (
    data.advance &&
    (docType !== "invoice" ||
      data.revenueDate ||
      data.revenueAccountId ||
      data.segmentId ||
      selections.length)
  )
    throw new SettingsError("前受金の請求書に売上の計上や充当は指定できません");
  if (!selections.length) return Prisma.DbNull;
  if (
    docType !== "invoice" ||
    unique(selections.map((a) => a.invoiceId)).length !== selections.length ||
    selections.reduce((sum, a) => sum + a.amount, 0n) > total
  )
    throw new SettingsError("前受金の選択と充当額を確認してください");
  const partnerId = await canonicalPartner(tx, data.partnerId);
  const snapshots: AdvanceSelection[] = [];
  for (const selection of selections) {
    const source = await tx.invoice.findUnique({ where: { id: selection.invoiceId } });
    if (
      !source?.advance ||
      !ISSUED_STATUSES.includes(source.status) ||
      (await canonicalPartner(tx, source.partnerId)) !== partnerId
    )
      throw new SettingsError("取引先の前受金を選び直してください");
    snapshots.push({
      invoiceId: source.id,
      number: source.number,
      name: readLines(source.lines)[0]!.name,
      amount: String(selection.amount),
    });
  }
  return json(snapshots);
}

export async function advanceStates(
  db: Db,
  sources: readonly Pick<Invoice, "id" | "number" | "payments">[],
) {
  const states = new Map(
    sources.map((source) => {
      // Applications are added below; the caller's own row must not see them.
      const payments = [...readPayments(source.payments)];
      const deposits = payments.filter((p) => !p.cancelledAt && !p.kind);
      const lastPaid = deposits.reduce<CalendarDate | null>(
        (last, p) => (!last || p.paidOn > last ? p.paidOn : last),
        null,
      );
      const documents = payments.some((p) => p.kind === "refund" && !p.cancelledAt)
        ? [source.number]
        : [];
      return [source.id, { payments, lastPaid, documents }] as const;
    }),
  );
  if (sources.length) {
    const applications = await db.invoice.findMany({
      where: {
        docType: "invoice",
        advance: false,
        payments: {
          array_contains: [
            {
              kind: "advance",
              ...(sources.length === 1 ? { advanceInvoiceId: sources[0]!.id } : {}),
            },
          ],
        },
      },
      select: { number: true, payments: true },
    });
    for (const invoice of applications) {
      for (const payment of readPayments(invoice.payments)) {
        if (payment.kind !== "advance" || payment.cancelledAt) continue;
        const state = states.get(payment.advanceInvoiceId!);
        if (!state) continue;
        state.payments.push(payment);
        state.documents.push(invoice.number);
      }
    }
  }
  return new Map(
    [...states].map(([id, state]) => [
      id,
      {
        ...advanceBalance(state.payments.map(paymentAmounts)),
        lastPaid: state.lastPaid,
        documents: unique(state.documents),
      },
    ]),
  );
}

export async function listAvailableAdvances(db: Db) {
  const sources = await db.invoice.findMany({
    where: { advance: true, status: { in: [...ISSUED_STATUSES] } },
    include: { partner: { select: { mergedIntoId: true } } },
    orderBy: { issueDate: "asc" },
  });
  const states = await advanceStates(db, sources);
  return sources.flatMap((source) => {
    const state = states.get(source.id)!;
    if (!state.lastPaid || state.remaining <= 0n) return [];
    return [
      {
        invoiceId: source.id,
        partnerId: source.partner.mergedIntoId ?? source.partnerId,
        number: source.number,
        name: readLines(source.lines)[0]!.name,
        lastPaid: state.lastPaid,
        remaining: String(state.remaining),
      },
    ];
  });
}

type Settlement =
  | {
      kind: "advance";
      advanceInvoiceId: string;
      amount: Money;
      printed: boolean;
      paidOn?: CalendarDate;
    }
  | { kind: "refund"; amount: Money; paidOn: CalendarDate; walletId: string; memo?: string | null };

/** The caller holds both invoices in ID order, including on issue. */
async function settleAdvance(
  tx: Tx,
  current: Invoice,
  data: Settlement,
  options: ActorOptions & { today?: CalendarDate },
) {
  const source =
    data.kind === "refund"
      ? current
      : await tx.invoice.findUniqueOrThrow({ where: { id: data.advanceInvoiceId } });
  if (!source.advance || !ISSUED_STATUSES.includes(source.status))
    throw new SettingsError("前受金の請求書を選んでください");
  const partnerId = await canonicalPartner(tx, source.partnerId);
  const state = (await advanceStates(tx, [source])).get(source.id)!;
  if (!state.lastPaid) throw new SettingsError("前受金の入金を確認してください");
  let start = state.lastPaid;
  let limit = state.remaining;
  if (data.kind === "advance") {
    if (
      current.advance ||
      !current.journalEntryId ||
      partnerId !== (await canonicalPartner(tx, current.partnerId))
    )
      throw new SettingsError("同じ取引先の請求書を選んでください");
    await assertInvoicePayable(tx, current);
    start = advanceStart(fromDbDate(current.revenueDate ?? current.issueDate), start);
    limit = advanceLimit(limit, balanceOf(current)!);
  }
  const paidOn = data.paidOn ?? start;
  if (paidOn < start || (data.paidOn && paidOn > (options.today ?? todayInJapan())))
    throw new SettingsError(`日付は ${displayDate(start)} から今日までで選んでください`, {
      field: "paidOn",
    });
  if (data.amount > limit)
    throw new SettingsError(`前受金 ${source.number} の上限は ${formatYen(limit)} 円です`, {
      field: "amount",
    });
  const fiscalYear = await lockFiscalYearFor(tx, paidOn, "paidOn");
  const entry = buildAdvanceSettlement(
    {
      invoiceId: current.id,
      number: current.number,
      partnerId,
      amount: data.amount,
      paidOn,
      ...(data.kind === "refund" ? { walletId: data.walletId, memo: data.memo } : {}),
    },
    await loadSimpleEntryContext(tx, fiscalYear),
  );
  const posted = await postJournalEntryInTransaction(
    tx,
    { ...entry, fiscalYearId: fiscalYear.id },
    options,
  );
  const payment: StoredInvoicePayment = {
    ...data,
    paidOn,
    amount: String(data.amount),
    fee: "0",
    id: newId(),
    journalEntryId: posted.id,
    ...(data.kind === "advance" ? { advanceNumber: source.number } : {}),
    createdAt: new Date().toISOString(),
    createdBy: options.actor,
    cancelledAt: null,
    cancelReason: null,
    reversalEntryId: null,
  };
  const row = await tx.invoice.update({
    where: { id: current.id },
    data: {
      payments: json([...readPayments(current.payments), payment]),
      status:
        data.kind === "advance" && balanceOf(current) === data.amount ? "paid" : current.status,
    },
  });
  await appendAuditLog(tx, {
    actor: options.actor,
    action: data.kind === "refund" ? "invoice.refund" : "invoice.apply_advance",
    entity: "invoice",
    entityId: row.id,
    before: { remaining: balanceOf(current), advanceRemaining: state.remaining },
    after: {
      ...payment,
      remaining: balanceOf(row),
      advanceRemaining: state.remaining - data.amount,
    },
  });
  return row;
}

export async function applyInvoiceAdvance(
  db: Db,
  id: string,
  input: unknown,
  options: ActorOptions & { today?: CalendarDate },
) {
  const data = advanceApplicationSchema.parse(input);
  const change = runInTransaction(db, async (tx) => {
    await lockSettings(tx, "partners");
    const connection = await invoiceConnection(tx, id);
    await orderHook()?.lock(tx, connection);
    const [current] = await lockInvoiceSources(tx, unique([id, data.advanceInvoiceId]));
    return toRecord(
      await settleAdvance(tx, current!, { ...data, kind: "advance", printed: false }, options),
    );
  });
  return afterInvoiceChange(db, id, options, change);
}

export async function refundInvoiceAdvance(
  db: Db,
  id: string,
  input: unknown,
  options: ActorOptions & { today?: CalendarDate },
) {
  const data = advanceRefundSchema.parse(input);
  return runInTransaction(db, async (tx) =>
    toRecord(
      await settleAdvance(tx, await lockInvoice(tx, id), { ...data, kind: "refund" }, options),
    ),
  );
}

export interface InvoicePaymentPosting {
  paidOn: CalendarDate;
  walletId: string;
  amount: Money;
  fee: Money;
  statementLineId: string | null;
}

/** Records one allocation on the locked invoice. The caller owns the statement state. */
export async function postInvoicePaymentInTransaction(
  tx: Tx,
  current: Invoice,
  data: InvoicePaymentPosting,
  options: ActorOptions,
) {
  const id = current.id;
  const { paidOn, walletId, amount, fee, statementLineId } = data;
  if (!current.advance && !current.journalEntryId)
    throw new SettingsError("売掛金の仕訳が見つかりません");
  const receivable = current.journalEntryId
    ? await tx.journalEntry.findUniqueOrThrow({
        where: { id: current.journalEntryId },
        select: { entryDate: true },
      })
    : null;
  const revenueDate = fromDbDate(receivable?.entryDate ?? current.issueDate);
  const issueDate = fromDbDate(current.issueDate);
  if (paidOn < invoicePaymentStart(issueDate, revenueDate)) {
    throw new SettingsError(
      revenueDate < issueDate
        ? "入金日は売上の計上日以後にしてください"
        : "入金日は発行日以後にしてください",
      { field: "paidOn" },
    );
  }
  const payments = readPayments(current.payments);
  const balance = balanceOf(current)!;
  if (amount + fee > balance) {
    throw new SettingsError(`入金額と手数料の合計が残高 ${formatYen(balance)} 円を超えています`, {
      field: "amount",
    });
  }

  const fiscalYear = await lockFiscalYearFor(tx, paidOn, "paidOn");
  const recipient = readRecipientSnapshot(current.recipientSnapshot);
  const partnerName =
    recipient?.name ??
    (await tx.partner.findUniqueOrThrow({ where: { id: current.partnerId } })).name;
  let entry: JournalEntryInput | undefined;
  let journalEntryId: string;
  let applicationEntryId: string | undefined;
  try {
    const input = {
      invoiceId: id,
      number: current.number,
      partnerId: current.partnerId,
      partnerName,
      paidOn,
      walletId,
      amount,
      fee,
      segmentId: current.segmentId,
    };
    const context = await loadSimpleEntryContext(tx, fiscalYear);
    const advance =
      paidOn < revenueDate ? buildAdvanceInvoicePayment(input, revenueDate, context) : null;
    const applicationYear = advance ? await lockFiscalYearFor(tx, revenueDate, "paidOn") : null;
    entry = current.advance
      ? buildAdvanceReceipt(input, context)
      : (advance?.receipt ?? buildInvoicePaymentEntry(input, context));
    const posted = await postJournalEntryInTransaction(
      tx,
      { ...entry, fiscalYearId: fiscalYear.id },
      options,
    );
    journalEntryId = posted.id;
    if (advance && applicationYear) {
      entry = advance.application;
      applicationEntryId = (
        await postJournalEntryInTransaction(
          tx,
          { ...entry, fiscalYearId: applicationYear.id },
          options,
        )
      ).id;
    }
  } catch (error) {
    if (error instanceof LedgerValidationError) {
      throw withLedgerFields(error, paymentField(entry));
    }
    throw error;
  }

  const payment: StoredInvoicePayment = {
    id: newId(),
    paidOn,
    walletId,
    walletTransactionId: statementLineId,
    amount: amount.toString(),
    fee: fee.toString(),
    journalEntryId,
    ...(applicationEntryId ? { applicationEntryId } : {}),
    createdAt: new Date().toISOString(),
    createdBy: options.actor,
    cancelledAt: null,
    cancelReason: null,
    reversalEntryId: null,
  };
  if (statementLineId && current.paymentMethods.includes("card")) {
    const line = await tx.walletTransaction.findUniqueOrThrow({
      where: { id: statementLineId },
      select: { raw: true },
    });
    if (cardInvoiceId(line.raw)) await markCardPaid(tx, id, options.actor);
  }
  await queueChatEvent(tx, "deposit", payment.id);
  const next = [...payments, payment];
  const remaining = balance - amount - fee;
  const row = await tx.invoice.update({
    where: { id },
    data: { payments: json(next), status: remaining === 0n ? "paid" : current.status },
  });
  await appendAuditLog(tx, {
    actor: options.actor,
    action: "invoice.pay",
    entity: "invoice",
    entityId: id,
    before: { remaining: balance },
    after: { ...payment, remaining },
  });
  return { invoice: toRecord(row), journalEntryId };
}

/**
 * 入金の取消 (18 §5.2): the payment's entry is reversed (`voidJournalEntryWithOpenDate`), the payment
 * keeps its row with the cancellation and the reversal, the balance comes back, a statement line goes
 * back to `pending`, and a paid invoice returns to 送付済み (when it was sent) or 発行済み.
 */
export async function cancelInvoicePayment(
  db: Db,
  id: string,
  input: CancelInvoicePaymentInput,
  options: ActorOptions,
): Promise<InvoiceRecord> {
  const data = cancelInvoicePaymentSchema.parse(input);
  const change = runInTransaction(db, async (tx) => {
    const snapshot = await tx.invoice.findUniqueOrThrow({
      where: { id },
      select: { payments: true },
    });
    const sourceId = readPayments(snapshot.payments).find(
      (p) => p.id === data.paymentId,
    )?.advanceInvoiceId;
    if (sourceId) await orderHook()?.lock(tx, await invoiceConnection(tx, id));
    const current = sourceId
      ? (await lockInvoiceSources(tx, [id, sourceId]))[0]!
      : await lockInvoice(tx, id);
    const payments = readPayments(current.payments);
    const index = payments.findIndex((payment) => payment.id === data.paymentId);
    const payment = payments[index];
    if (!payment) {
      throw new SettingsError("入金が見つかりません。画面を読み込み直してください", {
        field: "paymentId",
      });
    }
    if (payment.cancelledAt) {
      throw new SettingsError("この入金は取消済みです。画面を読み込み直してください", {
        field: "paymentId",
      });
    }
    if (payment.kind === "advance" && payment.printed)
      throw new SettingsError("請求書を無効にすると前受金の充当も取り消されます");
    if (payment.kind !== "refund") await assertNoReceiptInForce(tx, id);
    if (current.advance && !payment.kind) {
      const state = (await advanceStates(tx, [current])).get(id)!;
      if (state.remaining < BigInt(payment.amount) + BigInt(payment.fee)) {
        throw new SettingsError(
          `先に ${state.documents.join("、")} の充当・返金を取り消してください`,
        );
      }
    }
    const line = payment.walletTransactionId
      ? await lockWalletTransaction(tx, payment.walletTransactionId)
      : null;

    const existing = await existingReversal(tx, payment.journalEntryId);
    let reversalEntryId = existing.reversalId;
    if (!existing.voided) {
      const { reversal } = await voidJournalEntryWithOpenDate(
        tx,
        payment.journalEntryId,
        { reason: data.reason },
        { ...options, owner: "invoice" },
      );
      reversalEntryId = reversal.id;
    }

    let applicationReversalEntryId: string | undefined;
    if (payment.applicationEntryId) {
      const { reversal } = await voidJournalEntryWithOpenDate(
        tx,
        payment.applicationEntryId,
        { reason: data.reason },
        { ...options, owner: "invoice" },
      );
      applicationReversalEntryId = reversal.id;
    }

    const cancelledAllocation = line
      ? await cancelStatementDeposit(tx, payment.journalEntryId, options)
      : false;
    if (
      !cancelledAllocation &&
      line &&
      line.status === "registered" &&
      line.journalEntryId === payment.journalEntryId
    ) {
      await tx.walletTransaction.update({
        where: { id: line.id },
        data: { status: "pending", journalEntryId: null, settledAt: null },
      });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "wallet_transaction.unregister",
        entity: "wallet_transaction",
        entityId: line.id,
        before: { status: line.status, journalEntryId: line.journalEntryId },
        after: { status: "pending", journalEntryId: null },
        reason: data.reason,
      });
    }

    const cancelled: StoredInvoicePayment = {
      ...payment,
      cancelledAt: new Date().toISOString(),
      cancelReason: data.reason,
      reversalEntryId,
      ...(applicationReversalEntryId ? { applicationReversalEntryId } : {}),
    };
    const next = payments.map((item, position) => (position === index ? cancelled : item));
    const status: InvoiceStatus =
      current.status === "paid" && payment.kind !== "refund"
        ? current.sentAt
          ? "sent"
          : "issued"
        : current.status;
    const row = await tx.invoice.update({
      where: { id },
      data: { payments: json(next), status },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action:
        payment.kind === "refund"
          ? "invoice.cancel_refund"
          : payment.kind === "advance"
            ? "invoice.cancel_advance"
            : "invoice.cancel_payment",
      entity: "invoice",
      entityId: id,
      before: { status: current.status, payment },
      after: { status: row.status, payment: cancelled },
      reason: data.reason,
    });
    return toRecord(row);
  });
  return afterInvoiceChange(db, id, options, change);
}

// ---------------------------------------------------------------------------
// Writes: 発行した PDF を証憑に (18 §11)
// ---------------------------------------------------------------------------

/**
 * Ties the stored copy of an issued document's PDF (a document the app saved with
 * `source = generated`) to the document: `Invoice.pdfDocumentId` (set once; the DB trigger refuses
 * a second value) and the 証憑's links to the invoice and to its 売掛金 entry (`linkDocument`). Drafts have
 * no copy and void documents never change. Attaching the same document again changes nothing.
 */
export async function attachInvoicePdf(
  db: Db,
  id: string,
  input: { documentId: string },
  options: ActorOptions,
): Promise<InvoiceRecord> {
  return runInTransaction(db, async (tx) => {
    const current = await lockInvoice(tx, id);
    switch (current.status) {
      case "draft":
        throw new SettingsError("下書きの PDF は証憑にしません。発行してから保存します");
      case "void":
        throw new SettingsError("無効の書類には PDF を保存できません");
      case "issued":
      case "sent":
      case "paid":
        break;
    }
    if (
      current.paymentMethods.includes("card") &&
      needsInvoiceCardLink(
        current,
        await tx.invoiceCardLink.findUnique({ where: { invoiceId: id } }),
      )
    )
      throw new SettingsError(CARD_LINK_ERROR);
    if (current.pdfDocumentId === input.documentId) return toRecord(current);
    if (current.pdfDocumentId !== null) {
      throw new SettingsError("この書類の PDF はすでに証憑に保存しています");
    }
    await linkDocument(tx, { kind: "invoice", id, documentId: input.documentId }, options);
    // The copy is the evidence of the 売掛金 / 売上 entry too (it shows on the entry's detail).
    if (current.journalEntryId) {
      await linkDocument(
        tx,
        { kind: "journal_entry", id: current.journalEntryId, documentId: input.documentId },
        options,
      );
    }
    const row = await tx.invoice.update({
      where: { id },
      data: { pdfDocumentId: input.documentId },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "invoice.attach_pdf",
      entity: "invoice",
      entityId: id,
      before: { pdfDocumentId: null },
      after: { pdfDocumentId: input.documentId },
    });
    return toRecord(row);
  });
}

// ---------------------------------------------------------------------------
// Writes: 請求の設定 (18 §10)
// ---------------------------------------------------------------------------

export async function updateInvoiceLogo(db: Db, png: Uint8Array | null, options: ActorOptions) {
  const logo = png ? `data:image/png;base64,${Buffer.from(png).toString("base64")}` : null;
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await requireCompanyRow(tx);
    if (company.invoiceLogoImage === logo) return;
    await tx.company.update({ where: { id: company.id }, data: { invoiceLogoImage: logo } });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.update",
      entity: "company",
      entityId: company.id,
      before: { logoImageSha256: sealImageHash(company.invoiceLogoImage) },
      after: { logoImageSha256: sealImageHash(logo) },
    });
  });
}

/** Saves the normalized PNG for future issues. Document snapshots already contain their own copy. */
export async function updateInvoiceSeal(
  db: Db,
  png: Uint8Array | null,
  options: ActorOptions,
): Promise<void> {
  const sealImage = png ? `data:image/png;base64,${Buffer.from(png).toString("base64")}` : null;
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await requireCompanyRow(tx);
    if (company.invoiceSealImage === sealImage) return;
    await tx.company.update({
      where: { id: company.id },
      data: { invoiceSealImage: sealImage },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.update",
      entity: "company",
      entityId: company.id,
      before: { sealImageSha256: sealImageHash(company.invoiceSealImage) },
      after: { sealImageSha256: sealImageHash(sealImage) },
    });
  });
}

/**
 * Saves the 振込先 printed on invoices (`Company.bankAccountForInvoice`). Issued invoices keep the
 * copy they were issued with. Audited as `company.update` with the bank account only.
 */
export async function updateInvoiceSettings(
  db: Db,
  input: InvoiceSettingsInput,
  options: ActorOptions,
): Promise<InvoiceSettings> {
  const bankAccount = invoiceSettingsSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await requireCompanyRow(tx);
    const before = readBankAccount(company.bankAccountForInvoice);
    if (stableJson(before) !== stableJson(bankAccount)) {
      await tx.company.update({
        where: { id: company.id },
        data: { bankAccountForInvoice: bankAccount ? json(bankAccount) : Prisma.DbNull },
      });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "company.update",
        entity: "company",
        entityId: company.id,
        before: { bankAccountForInvoice: before },
        after: { bankAccountForInvoice: bankAccount },
      });
    }
    return getInvoiceSettings(tx);
  });
}

/** 「見積書（下書き）」 / the number: how the audit log names a document. */
