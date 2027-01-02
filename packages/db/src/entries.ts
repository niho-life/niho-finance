import { requireBookExpenses } from "./book-expenses";
import { requireStatements, withdrawalPayments } from "./book-statements";
import { effectiveBooks } from "./company-features";
import { ensureFiscalYears } from "./settings";
import type { WithdrawalPayment } from "./outgoing-allocations";
import {
  payrollEntrySelect,
  payrollSearchScope,
  payrollRedactions,
  type PayrollVisibility,
} from "./payroll-privacy";
import { normalizeEvidenceNumber } from "./evidence-correspondence";
import {
  prepareExternalDocumentNumber,
  saveExternalDocumentNumber,
} from "./external-document-numbers";
/**
 * 取引 (11-transactions §1–§6, §9): the journal list and the detail with its chain and history, the
 * options of the forms, and the writes of the transaction screens. 収入 / 支出 / 振替 / 伝票 are posted
 * through `postJournalEntryInTransaction` (numbering, the ledger rules, the audit log); a void of an
 * entry in a closed month is dated on the first open day; a correction voids, posts the replacement
 * and links it (`replacedById`) in one transaction. Nothing posted is ever rewritten.
 */
import {
  allowedSimpleEntryAccount,
  allowsSmallPurchaseException,
  buildDetailedSimpleEntry,
  buildSimpleEntry,
  buildVoucherEntry,
  assertValidEntry,
  entryTemplateOn,
  voucherLineTaxAmount,
  CORPORATE_SEGMENT_CODE,
  differsOnlyInFoodRate,
  displayDate,
  ENTRY_KIND_LABELS,
  firstOpenDate,
  getTaxCategory,
  INPUT_TAX_ACCOUNT_CODE,
  OUTPUT_TAX_ACCOUNT_CODE,
  resolveTaxRule,
  normalSide,
  parseYenInput,
  parseYearEndSourceId,
  isMonthlyInventorySource,
  DEPRECIATION_EXPENSE_CODE,
  SOURCE_KIND_LABELS,
  splitTaxInclusive,
  taxCategoryCodeOn,
  prepaidPaymentDetail,
  isLocked,
  LedgerValidationError,
  sum,
  type AccountGroup,
  type AccountingMethod,
  type AccountKind,
  type CalendarDate,
  type ConsumptionTaxMethod,
  type EntryAccount,
  type EntryKind,
  type EntryStatus,
  type FiscalYearStatus,
  type JournalEntryInput,
  type JournalLineInput,
  type LedgerError,
  type LedgerErrorCode,
  type Money,
  type Side,
  type SimpleEntryContext,
  type SourceKind,
  type TaxDirection,
  type TaxKind,
  type TaxRateRule,
  type WalletKind,
  walletAccountIdsOf,
} from "@niho-finance/ledger";
import { Prisma, type FiscalYear } from "./prisma";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { loadConsumptionTaxAssessments } from "./consumption-tax-assessment";
import { loadTaxRules } from "./tax-rules";
export { loadTaxRules } from "./tax-rules";
import { ACTIVE_SPLIT_CHILD } from "./document-split-scope";
import { fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import {
  emailAttachmentProblem,
  expenseEvidenceProblem,
  UNCLASSIFIED_ATTACHMENT_WHERE,
} from "./evidence-review";
import { linkEvidenceGroup } from "./evidence-correspondence";
import { SettingsError } from "./errors";
import { applyNewEntrySegment, newEntrySegmentOverride, usesSegments } from "./company-features";
import { newId } from "./ids";
import { parseEntryTemplateBody } from "./entry-template-body";
import {
  CARRIED_OPENING_CORRECTION,
  isMonthlyDepreciationEntry,
  loadValidationContext,
  loadBookOnlyContext,
  assertBookOnlyPurchases,
  isCarriedOpening,
  JournalEntryNotFoundError,
  loadStoredEntry,
  postJournalEntryInTransaction,
  voidJournalEntryInTransaction,
  type ActorOptions,
  type CarriedOpeningOptions,
  type StoredJournalEntry,
  type VoidJournalEntryResult,
} from "./journal";
import { toFiscalYearContext } from "./fiscal-year-read";
import {
  copiedVoucherSchema,
  correctEntrySchema,
  simpleEntrySchema,
  voidEntrySchema,
  VOUCHER_KINDS,
  voucherEntrySchema,
  type CorrectEntryInput,
  type EntriesFilter,
  type ParsedSimpleEntry,
  type SimpleEntryFormInput,
  type VoidEntryInput,
  type VoucherEntryFormInput,
} from "./schemas/entries";
import { idField, taxCategoryCodeField } from "./schemas/fields";
import { listFiscalYears } from "./settings-read";
import { runInTransaction, type Tx } from "./transaction";

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

/** An entry as a link target (「No. 12」). */
export interface EntryRef {
  id: string;
  no: number;
  entryDate: CalendarDate;
}

const entryRefSelect = { id: true, no: true, entryDate: true } as const;

function toEntryRef(row: { id: string; no: number; entryDate: Date }): EntryRef {
  return { id: row.id, no: row.no, entryDate: fromDbDate(row.entryDate) };
}

function noFiscalYearMessage(date: CalendarDate): string {
  return `${displayDate(date)} を含む会計期間がありません。会計期間の中の日付にするか、設定 › 会計期間 で期を作ってください`;
}

/**
 * The fiscal year containing `date`, locked until the transaction ends (the lock
 * `postJournalEntry` takes too), so that its accounting method and close cannot change meanwhile.
 */
export async function lockFiscalYearOn(tx: Tx, date: CalendarDate): Promise<FiscalYear> {
  const day = toDbDate(date);
  const findYears = () =>
    tx.fiscalYear.findMany({
      where: { startDate: { lte: day }, endDate: { gte: day } },
      select: { id: true },
    });
  let years = await findYears();
  if (!years.length) {
    const company = await tx.company.findFirst({ select: { booksEnabled: true } });
    if (!effectiveBooks(company)) {
      await ensureFiscalYears(tx, date, false);
      years = await findYears();
    }
  }
  const [only] = years;
  if (!only || years.length > 1) {
    throw new LedgerValidationError([
      { code: "OUT_OF_FISCAL_YEAR", message: noFiscalYearMessage(date), field: "entryDate" },
    ]);
  }
  await tx.$queryRaw`SELECT "id" FROM "fiscal_year" WHERE "id" = ${only.id} FOR UPDATE`;
  const locked = await tx.fiscalYear.findUniqueOrThrow({ where: { id: only.id } });
  // The period may have changed while this transaction waited for the row lock.
  if (day < locked.startDate || day > locked.endDate) {
    throw new LedgerValidationError([
      { code: "OUT_OF_FISCAL_YEAR", message: noFiscalYearMessage(date), field: "entryDate" },
    ]);
  }
  return locked;
}

/**
 * When an entry can be voided or corrected, and the date of its reversal (11 §1): its own date, or
 * the first open date when its month is closed. `blocked` says why it cannot be.
 */
function reversalPlan(
  entry: { status: EntryStatus; kind: EntryKind; entryDate: CalendarDate },
  fiscalYear: FiscalYear,
): { date: CalendarDate | null; blocked: LedgerError | null } {
  if (entry.status === "voided") {
    return {
      date: null,
      blocked: { code: "ALREADY_VOIDED", message: "取消済みのため、訂正・取消はできません" },
    };
  }
  if (entry.kind === "reversal") {
    return {
      date: null,
      blocked: {
        code: "CANNOT_REVERSE_REVERSAL",
        message: "反対仕訳は訂正・取消できません。必要なら新しい仕訳を登録してください",
      },
    };
  }
  if (fiscalYear.status === "closed") {
    return {
      date: null,
      blocked: {
        code: "FISCAL_YEAR_CLOSED",
        message: `第 ${fiscalYear.no} 期は締め済みです。通常の仕訳を直すには締めを戻し、決算整理をやめてください`,
      },
    };
  }
  if (fiscalYear.status === "closing") {
    return {
      date: null,
      blocked: {
        code: "FISCAL_YEAR_CLOSING",
        message: `第 ${fiscalYear.no} 期は決算整理中です。通常の仕訳を直すには 月次・決算 › 決算 で決算整理をやめてください`,
      },
    };
  }
  const period = toFiscalYearContext(fiscalYear);
  if (!isLocked(entry.entryDate, period)) return { date: entry.entryDate, blocked: null };
  const open = firstOpenDate(period);
  if (open) return { date: open, blocked: null };
  return {
    date: null,
    blocked: {
      code: "PERIOD_LOCKED",
      message: `第 ${fiscalYear.no} 期は ${displayDate(period.lockedThrough ?? period.endDate)} まですべて締めています。訂正・取消するには 設定 › 会計期間 で締めを戻してください`,
    },
  };
}

// ---------------------------------------------------------------------------
// Errors on the form fields
// ---------------------------------------------------------------------------

const DATE_CODES: ReadonlySet<LedgerErrorCode> = new Set([
  "INVALID_DATE",
  "OUT_OF_FISCAL_YEAR",
  "PERIOD_LOCKED",
  "FISCAL_YEAR_CLOSED",
  "FISCAL_YEAR_CLOSING",
]);

/** The input of a line each line-level error is about. */
const LINE_FIELDS: Partial<
  Record<LedgerErrorCode, "side" | "amount" | "tax" | "account" | "sub" | "segment">
> = {
  INVALID_SIDE: "side",
  INVALID_AMOUNT: "amount",
  NON_POSITIVE_AMOUNT: "amount",
  INVALID_TAX_AMOUNT: "tax",
  TAX_AMOUNT_NOT_ALLOWED: "tax",
  TAX_CATEGORY_REQUIRED: "tax",
  UNKNOWN_TAX_CATEGORY: "tax",
  TAX_RULE_MISSING: "tax",
  BOOK_ONLY_PURCHASE_INELIGIBLE: "tax",
  UNKNOWN_ACCOUNT: "account",
  ACCOUNT_INACTIVE: "account",
  UNKNOWN_SUB_ACCOUNT: "sub",
  SUB_ACCOUNT_MISMATCH: "sub",
  SEGMENT_REQUIRED: "segment",
};

const VOUCHER_LINE_FIELD = {
  side: "side",
  amount: "amount",
  tax: "taxCategoryCode",
  account: "accountId",
  sub: "subAccountId",
  segment: "segmentId",
} as const;

function headerField(error: LedgerError): string | undefined {
  if (error.field) return error.field;
  if (DATE_CODES.has(error.code)) return "entryDate";
  if (error.code === "DESCRIPTION_REQUIRED") return "description";
  return undefined;
}

/** A 伝票 error → `entryDate`, `description` or `lines.<n>.<field>`; balance errors stay on the form. */
function voucherField(error: LedgerError): string | undefined {
  const header = headerField(error);
  if (header) return header;
  const input = LINE_FIELDS[error.code];
  if (!input || error.lineIndex === undefined) return undefined;
  return `lines.${error.lineIndex}.${VOUCHER_LINE_FIELD[input]}`;
}

/**
 * A 収入 / 支出 / 振替 error → the field that chose the line's account. The lines are in the order
 * `buildSimpleEntry` writes them: 収入 [入金先, 収益, 仮受?], 支出 [科目, 仮払?, 支払元],
 * 振替 [入金先, 手数料?, 仮払?, 出金元]. Errors of the added tax lines stay on the form.
 */
function simpleField(input: Pick<ParsedSimpleEntry, "type">, entry: JournalEntryInput | undefined) {
  return (error: LedgerError): string | undefined => {
    const header = headerField(error);
    if (header) return header;
    const kind = LINE_FIELDS[error.code];
    if (!kind || error.lineIndex === undefined || !entry) return undefined;
    const index = error.lineIndex;
    const last = entry.lines.length - 1;
    if (input.type === "transfer") {
      if (index === 0) return kind === "amount" ? "amount" : "toWalletId";
      if (index === last) return kind === "amount" ? "amount" : "fromWalletId";
      return "fee";
    }
    const mainIndex = input.type === "income" ? 1 : 0;
    const counterIndex = input.type === "income" ? 0 : last;
    if (index === counterIndex) return kind === "amount" ? "amount" : "counterpart";
    if (index !== mainIndex) return undefined;
    switch (kind) {
      case "amount":
        return "amount";
      case "tax":
        return "taxCategoryCode";
      case "account":
      case "sub":
        return "accountId";
      case "segment":
        return "segmentId";
      case "side":
        return undefined;
    }
  };
}

/** 「2 行目（4010）の」「1 行目の」: the ledger's way of naming a line. */
const LINE_PREFIX = /^\d+ 行目(?:（[^）]*）)?の/;

function withFields(
  error: LedgerValidationError,
  fieldOf: (error: LedgerError) => string | undefined,
  options: { dropLineNo?: boolean } = {},
): LedgerValidationError {
  return new LedgerValidationError(
    error.errors.map((item) => {
      const field = fieldOf(item);
      if (!field) return item;
      // A form without rows (収入・支出・振替) shows a line's message under the field that chose the
      // line's account: the line number means nothing there.
      const message =
        options.dropLineNo && item.field === undefined
          ? item.message.replace(LINE_PREFIX, "")
          : item.message;
      return { ...item, field, message };
    }),
  );
}

// ---------------------------------------------------------------------------
// Writes: 収入 / 支出 / 振替 / 伝票
// ---------------------------------------------------------------------------

/** The accounts, wallets and rules `buildSimpleEntry` (and the invoice entries) build from. */
export async function loadSimpleEntryContext(
  tx: Tx,
  fiscalYear: FiscalYear,
): Promise<SimpleEntryContext> {
  const accounts = await tx.account.findMany({
    select: {
      id: true,
      code: true,
      name: true,
      kind: true,
      defaultTaxCategoryCode: true,
      isCashLike: true,
      isActive: true,
    },
  });
  const wallets = await tx.wallet.findMany({
    select: {
      id: true,
      name: true,
      accountId: true,
      subAccountId: true,
      defaultSegmentId: true,
      isActive: true,
    },
  });
  const corporate = await tx.segment.findUnique({
    where: { code: CORPORATE_SEGMENT_CODE },
    select: { id: true },
  });
  return {
    accountingMethod: fiscalYear.accountingMethod,
    taxRules: await loadTaxRules(tx),
    accounts: new Map(accounts.map((account) => [account.id, account])),
    wallets: new Map(wallets.map((wallet) => [wallet.id, wallet])),
    corporateSegmentId: corporate?.id ?? null,
  };
}

import type { PostedSimpleEntry } from "./journal-types";
export type { PostedSimpleEntry } from "./journal-types";

export function assertExpenseReceiptSplitAmount(receiptAmount: bigint | null, total: bigint): void {
  if (receiptAmount === null) {
    throw new SettingsError("証憑の金額を記録してから明細に分けてください", {
      field: "documentId",
    });
  }
  if (total > receiptAmount) {
    throw new SettingsError("明細の合計が証憑の金額を超えています", {
      field: "documentId",
    });
  }
}

export async function lockAvailableEvidence(
  tx: Tx,
  documentId: string,
  expense = true,
  report?: { id: string; amount: bigint },
  reimbursement = false,
): Promise<string[] | undefined> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "document" WHERE "id" = ${documentId} FOR UPDATE`;
  const sameReportClaims =
    report && locked.length
      ? await tx.expenseClaim.findMany({
          where: { documentId, reportId: report.id, journalEntry: { status: "posted" } },
          select: { journalEntryId: true, amount: true },
        })
      : [];
  const allowedEntryIds = sameReportClaims.map((claim) => claim.journalEntryId);
  const evidence = locked.length
    ? await tx.document.findUnique({
        where: { id: documentId },
        select: {
          status: true,
          amount: true,
          splitChildren: { where: ACTIVE_SPLIT_CHILD, select: { id: true }, take: 1 },
          evidenceDisposition: true,
          expenseDecision: true,
          relatedEvidenceId: true,
          emailAttachments: {
            where: UNCLASSIFIED_ATTACHMENT_WHERE,
            select: { emailId: true },
            take: 1,
          },
          payableEntry: { select: { status: true } },
          cardReceipts: { where: { status: "submitted" }, select: { id: true }, take: 1 },
          expenseClaims: {
            where: {
              journalEntry: { status: "posted" },
              journalEntryId: { notIn: allowedEntryIds },
            },
            select: { id: true },
            take: 1,
          },
          links: {
            where: {
              OR: [
                { journalEntry: { status: "posted", id: { notIn: allowedEntryIds } } },
                { invoice: { isNot: null } },
                { walletTransaction: { cancelledAt: null, journalEntry: { status: "posted" } } },
              ],
            },
            select: { id: true },
            take: 1,
          },
        },
      })
    : null;
  if (!evidence || evidence.status === "voided") {
    throw new SettingsError("有効な証憑を選んでください", { field: "documentId" });
  }
  if (reimbursement && evidence.cardReceipts.length)
    throw new SettingsError("会社のカードの領収書は立替に使えません");
  if (evidence.splitChildren.length) {
    throw new SettingsError("元の証憑を分けたため、分けた証憑から記録してください", {
      field: "documentId",
    });
  }
  const problem =
    (expense ? expenseEvidenceProblem(evidence) : null) ??
    (await emailAttachmentProblem(tx, documentId));
  if (problem || evidence.emailAttachments.length) {
    throw new SettingsError(problem ?? "メールの代表の証憑から記録してください", {
      field: "documentId",
    });
  }
  if (
    evidence.payableEntry?.status === "posted" ||
    evidence.links.length > 0 ||
    evidence.expenseClaims.length > 0
  ) {
    throw new SettingsError(
      "この証憑から取引は登録済みです。証憑の画面で既存の取引を確認してください",
      {
        field: "documentId",
      },
    );
  }
  if (report && sameReportClaims.length) {
    const total = sameReportClaims.reduce((sum, claim) => sum + claim.amount, report.amount);
    assertExpenseReceiptSplitAmount(evidence.amount, total);
  }
  return report ? allowedEntryIds : undefined;
}

/** Posts settled or accrued 収入 / 支出 and 振替. Evidence and an accrual are saved atomically. */
export async function postSimpleEntry(
  db: Db,
  input: SimpleEntryFormInput,
  options: ActorOptions & {
    purchaseOrder?: { id: string; requestKey: string };
    numberedDocumentId?: string;
  },
): Promise<PostedSimpleEntry> {
  const data = simpleEntrySchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const flow = data.type === "transfer" ? null : data;
    const tradeId = flow?.timing === "later" ? newId() : undefined;
    if (flow?.documentId) await lockAvailableEvidence(tx, flow.documentId, flow.type === "expense");
    if (tradeId && flow?.partnerId) {
      const activePartner = await tx.partner.findFirst({
        where: { id: flow.partnerId, isActive: true },
        select: { id: true },
      });
      if (!activePartner) {
        throw new SettingsError("有効な取引先を選んでください", { field: "partnerId" });
      }
    }
    const amount = flow ? flow.amount + sum(flow.detailLines.map((line) => line.amount)) : 0n;
    const numberPlan =
      flow?.type === "expense"
        ? await prepareExternalDocumentNumber(tx, {
            ...flow,
            documentId: options.numberedDocumentId ?? flow.documentId,
            amount,
            payable: flow.timing === "later",
          })
        : null;
    let journal: JournalEntryInput | undefined;
    try {
      const fiscalYear = await lockFiscalYearOn(tx, data.entryDate);
      const context = await loadSimpleEntryContext(tx, fiscalYear);
      const commonSegment = await newEntrySegmentOverride(tx);
      const details = flow ? [flow, ...flow.detailLines] : [];
      if (data.type === "income" && details.some((line) => line.schedule))
        throw new SettingsError("支出の費用を選んでください");
      const payment = flow && prepaidPaymentDetail(flow, flow.entryDate, context);
      journal =
        data.type === "transfer"
          ? buildSimpleEntry(data, context)
          : buildDetailedSimpleEntry(
              {
                ...data,
                ...payment,
                segmentId: commonSegment ?? data.segmentId,
                detailLines: applyNewEntrySegment(
                  data.detailLines.map((line) =>
                    prepaidPaymentDetail(line, data.entryDate, context),
                  ),
                  commonSegment,
                ),
              },
              context,
            );
      const lines = applyNewEntrySegment(journal.lines, commonSegment);

      const input = {
        ...journal,
        lines,
        fiscalYearId: fiscalYear.id,
        ...(tradeId ? { sourceId: tradeId } : {}),
      };
      const entry = details.some((line) => line.schedule)
        ? await requireBookExpenses().postExpensePayment(tx, fiscalYear, input, details, options)
        : await postJournalEntryInTransaction(tx, input, options);
      if (!flow) return entry;
      await saveExternalDocumentNumber(tx, numberPlan, entry.id, options.actor);
      if (flow.documentId) {
        await linkEvidenceGroup(
          tx,
          { kind: "journal_entry", id: entry.id, documentId: flow.documentId },
          {
            ...options,
            transactionAmount: amount,
          },
        );
      }
      if (!tradeId || !flow.partnerId || !flow.dueDate) return entry;
      const trade = await tx.manualOpenTrade.create({
        data: {
          id: tradeId,
          direction: flow.type === "income" ? "receivable" : "payable",
          journalEntryId: entry.id,
          dueDate: toDbDate(flow.dueDate),
          partnerId: flow.partnerId,
          amount,
          balance: amount,
          ...(options.purchaseOrder
            ? {
                purchaseOrderId: options.purchaseOrder.id,
                purchaseOrderRequestKey: options.purchaseOrder.requestKey,
              }
            : {}),
        },
      });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "manual_open_trade.create",
        entity: "manual_open_trade",
        entityId: trade.id,
        after: trade,
      });
      return { ...entry, openTradeId: trade.id };
    } catch (error) {
      if (error instanceof LedgerValidationError) {
        if (flow?.detailLines.length) {
          throw withFields(error, headerField);
        }
        throw withFields(error, simpleField(data, journal), { dropLineNo: true });
      }
      throw error;
    }
  });
}

/**
 * A ledger rejection of a 収入 / 支出 / 振替 built elsewhere (定期取引の登録, 21-cashflow §10.5), with
 * the fields and messages `postSimpleEntry` gives the same problems (no line numbers).
 */
export function simpleEntryValidationError(
  type: ParsedSimpleEntry["type"],
  entry: JournalEntryInput | undefined,
  error: LedgerValidationError,
): LedgerValidationError {
  return withFields(error, simpleField({ type }, entry), { dropLineNo: true });
}

/** The rows of the entry being corrected, whose tax unchanged rows keep (11 §1). */
interface OriginalRows {
  accountingMethod: AccountingMethod;
  lines: readonly JournalLineInput[];
}

/**
 * An unchanged row of a correction keeps the original row's tax: recomputing it from the row (amount
 * × rate) can differ by a yen from the tax the 仮受・仮払 rows were written with (or, 経過措置, from
 * the creditable share). Rows are matched one to one on side, account, sub-account, amount and tax
 * category; only when both years use the same accounting method. Changed rows are computed.
 */
function keepUnchangedTax(
  lines: Parameters<typeof buildVoucherEntry>[0]["lines"],
  original: OriginalRows | undefined,
  accountingMethod: AccountingMethod,
): Parameters<typeof buildVoucherEntry>[0]["lines"] {
  if (!original || original.accountingMethod !== accountingMethod) return lines;
  const unmatched = [...original.lines];
  return lines.map((line) => {
    const index = unmatched.findIndex(
      (row) =>
        row.side === line.side &&
        row.accountId === line.accountId &&
        (row.subAccountId ?? null) === (line.subAccountId ?? null) &&
        row.amount === line.amount &&
        row.taxCategoryCode === line.taxCategoryCode,
    );
    const [match] = index < 0 ? [] : unmatched.splice(index, 1);
    return match ? { ...line, taxAmount: match.taxAmount } : line;
  });
}

async function postVoucherInTransaction(
  tx: Tx,
  data: Parameters<typeof buildVoucherEntry>[0],
  options: ActorOptions,
  original?: OriginalRows,
  preserveSegments = false,
): Promise<StoredJournalEntry> {
  const fiscalYear = await lockFiscalYearOn(tx, data.entryDate);
  const commonSegment = await newEntrySegmentOverride(tx);
  const unmatched = [...(original?.lines ?? [])];
  const historicalSegments = new Set(unmatched.map((line) => line.segmentId));
  const segmentedLines =
    preserveSegments && commonSegment
      ? data.lines.map((line) => {
          const index = unmatched.findIndex(
            (row) =>
              row.side === line.side &&
              row.accountId === line.accountId &&
              (row.subAccountId ?? null) === (line.subAccountId ?? null) &&
              row.amount === line.amount &&
              row.taxCategoryCode === line.taxCategoryCode,
          );
          const [prior] = index < 0 ? [] : unmatched.splice(index, 1);
          const segmentId =
            line.segmentId && historicalSegments.has(line.segmentId)
              ? line.segmentId
              : prior
                ? (prior.segmentId ?? null)
                : commonSegment;
          return { ...line, segmentId };
        })
      : applyNewEntrySegment(data.lines, commonSegment);
  const lines = keepUnchangedTax(segmentedLines, original, fiscalYear.accountingMethod);
  const entry = buildVoucherEntry(
    { ...data, lines },
    { accountingMethod: fiscalYear.accountingMethod, taxRules: await loadTaxRules(tx) },
  );
  const postingLines = preserveSegments
    ? entry.lines
    : applyNewEntrySegment(entry.lines, commonSegment);
  return postJournalEntryInTransaction(
    tx,
    { ...entry, lines: postingLines, fiscalYearId: fiscalYear.id },
    options,
  );
}

const MONTHLY_CORRECTION = "月次確認で取り消してください";
const INVENTORY_CORRECTION = "棚卸の仕訳は 決算 で取り消してください";

export function isMonthlyAdjustmentEntry(
  entry: Pick<JournalEntryDetail, "kind" | "sourceKind" | "sourceId" | "lines">,
) {
  if (entry.sourceKind === "year_end")
    return ["prepaid", "prepaid_transfer"].includes(
      parseYearEndSourceId(entry.sourceId)?.purpose ?? "",
    );
  return (
    entry.sourceKind === "fixed_asset" &&
    entry.kind === "normal" &&
    entry.lines.some((line) => line.accountCode === DEPRECIATION_EXPENSE_CODE)
  );
}

export function isInventoryEntry(entry: {
  sourceKind: SourceKind;
  sourceId: string | null;
}): boolean {
  return (
    entry.sourceKind === "year_end" && parseYearEndSourceId(entry.sourceId)?.purpose === "inventory"
  );
}

/** The taxes saved with a template, for the rows posted with the saved amounts (11 §6.3). */
async function templateRows(
  tx: Tx,
  templateId: string,
  date: CalendarDate,
): Promise<OriginalRows | undefined> {
  const row = await tx.entryTemplate.findUnique({
    where: { id: templateId },
    select: { body: true },
  });
  const body = row && parseEntryTemplateBody(row.body);
  if (!body) return undefined;
  const years = await tx.fiscalYear.findMany({
    select: { startDate: true, endDate: true, accountingMethod: true },
  });
  const { lines } = entryTemplateOn(
    body,
    {
      fiscalYears: years.map((year) => ({
        ...year,
        startDate: fromDbDate(year.startDate),
        endDate: fromDbDate(year.endDate),
      })),
      accounts: await tx.account.findMany({
        where: { id: { in: body.lines.map((line) => line.accountId) } },
        select: { id: true, code: true },
      }),
      taxRules: await loadTaxRules(tx),
    },
    date,
  );
  return {
    accountingMethod: body.accountingMethod,
    lines: lines.flatMap((line) =>
      line.amount === null || line.taxAmount === null
        ? []
        : [{ ...line, amount: BigInt(line.amount), taxAmount: BigInt(line.taxAmount) }],
    ),
  };
}

/** Posts a 伝票 (11 §4.4). An unbalanced one is rejected with `UNBALANCED`. */
export async function postVoucherEntry(
  db: Db,
  input: VoucherEntryFormInput,
  options: ActorOptions & {
    copyFrom?: string;
    copyPreviewDate?: CalendarDate;
    templateId?: string;
  },
): Promise<StoredJournalEntry> {
  const data = options.copyFrom
    ? copiedVoucherSchema.parse(input)
    : voucherEntrySchema.parse(input);
  return runInTransaction(db, async (tx) => {
    try {
      if (!options.copyFrom)
        return await postVoucherInTransaction(
          tx,
          data,
          options,
          options.templateId
            ? await templateRows(tx, options.templateId, data.entryDate)
            : undefined,
        );
      const original = await loadStoredEntry(tx, options.copyFrom);
      if (await isCarriedOpening(tx, original, original.entryDate))
        throw new SettingsError(CARRIED_OPENING_CORRECTION);
      if (
        (await tx.expenseSchedulePosting.count({ where: { journalEntryId: original.id } })) ||
        isMonthlyInventorySource(original.sourceId) ||
        (await isMonthlyDepreciationEntry(tx, original))
      )
        throw new SettingsError(MONTHLY_CORRECTION);
      if (
        original.kind === "reversal" ||
        original.kind === "opening" ||
        isInventoryEntry(original) ||
        (data.kind === "transfer" && original.kind !== "transfer")
      )
        throw new SettingsError("この取引はコピーできません");
      const year = await tx.fiscalYear.findUniqueOrThrow({ where: { id: original.fiscalYearId } });
      const source = { ...original, accountingMethod: year.accountingMethod };
      const repriced = await previewVoucherCopyTax(tx, source, data.entryDate);
      const displayed =
        options.copyPreviewDate && options.copyPreviewDate !== data.entryDate
          ? await previewVoucherCopyTax(tx, source, options.copyPreviewDate)
          : repriced;
      const matches = (rows: readonly JournalLineInput[]) =>
        rows.length === data.lines.length &&
        data.lines.every((line, index) => {
          const row = rows[index];
          return (
            row &&
            row.side === line.side &&
            row.accountId === line.accountId &&
            row.taxCategoryCode === line.taxCategoryCode &&
            row.amount === line.amount &&
            (row.subAccountId ?? null) === (line.subAccountId ?? null)
          );
        });
      const destinationLines = repriced.lines;
      const canReprice =
        !repriced.review &&
        (matches(original.lines) || matches(destinationLines) || matches(displayed.lines)) &&
        destinationLines.length === data.lines.length &&
        // Another tax category chosen by hand comes with its own amounts.
        data.lines.every(
          (line, index) => line.taxCategoryCode === destinationLines[index]?.taxCategoryCode,
        );
      const lines = canReprice
        ? data.lines.map((line, index) => ({
            ...line,
            amount: destinationLines[index]?.amount ?? line.amount,
          }))
        : data.lines;
      return await postVoucherInTransaction(tx, { ...data, lines }, options, {
        accountingMethod: year.accountingMethod,
        lines: canReprice ? destinationLines : original.lines,
      });
    } catch (error) {
      if (error instanceof LedgerValidationError) throw withFields(error, voucherField);
      throw error;
    }
  });
}

// ---------------------------------------------------------------------------
// Writes: 取消 and 訂正
// ---------------------------------------------------------------------------

interface ReversalTarget {
  /** The date of the reversal: the original's, or the first open date of a closed month. */
  date: CalendarDate;
  kind: EntryKind;
  accountingMethod: AccountingMethod;
}

/**
 * The modules that own the entries they post (`sourceKind`): only they void them, so that the
 * document and the ledger move together (docs/decisions/2026-10-29-invoice-entries-locked.md).
 * Today: 請求 (`invoice`: the 売掛金 of an issued document and its payments) and 立替精算
 * (`expense`: the accrual of a claim and its payment, 23-users-and-expenses §5.2).
 */
const OWNED_SOURCE_KINDS: ReadonlySet<SourceKind> = new Set(["invoice", "expense"]);

export interface VoidOwnerOptions {
  /** The module voiding its own entry (e.g. `invoice` from `invoices.ts`); screens leave it out. */
  owner?: SourceKind | "manual_open_trade" | "payroll" | "outgoing_allocation";
}

/** Why an entry posted by the invoices cannot be voided or corrected on the transaction screen. */
function invoiceEntryMessage(number: string | null): string {
  const document = number && !number.includes("-draft-") ? `請求書 ${number}` : "請求書";
  return `${document} から作った仕訳です。取消・訂正は 請求 の画面で、書類を無効にするか入金を取り消して行います`;
}

const PAYROLL_CORRECTION =
  "給与から作った仕訳です。給与の支給・納付・年末調整の画面で確認してください";
const FIXED_ASSET_CORRECTION = "固定資産の取得の仕訳です。台帳の登録を先に取り消してください";
const OPEN_TRADE_CORRECTION = "後日入出金の仕訳です。取消は入金確認または支払で行ってください";
const EXPENSE_CLAIM_CORRECTION =
  "立替精算 から作った仕訳です。取消は 立替精算 の画面で、立替精算を取り消すか支払を取り消して行います";

async function ownedEntryProblem(
  db: Db,
  entry: {
    id: string;
    sourceKind: SourceKind;
    sourceId: string | null;
    kind: EntryKind;
    fiscalYearId: string;
    reversalOfId: string | null;
    entryDate: Date;
  },
  owner: VoidOwnerOptions["owner"],
): Promise<string | null> {
  if (
    entry.sourceKind === "wallet_txn" &&
    owner !== "outgoing_allocation" &&
    owner !== "manual_open_trade" &&
    (await db.depositAllocation.count({
      where: { journalEntryId: entry.id, statement: { amount: { lt: 0n } }, cancelledAt: null },
    }))
  )
    return "まとめた振込です。支払の画面で取り消すか、明細を未処理に戻してください";
  if (await isCarriedOpening(db, entry, fromDbDate(entry.entryDate)))
    return CARRIED_OPENING_CORRECTION;
  if (
    await db.expenseSchedule.count({
      where: {
        paymentLine: { journalEntryId: entry.id },
        postings: { some: { journalEntry: { status: "posted" } } },
      },
    })
  )
    return "前払費用の計上を先に取り消してください";
  if (await db.expenseSchedulePosting.count({ where: { journalEntryId: entry.id } }))
    return MONTHLY_CORRECTION;
  const acquisition = await db.fixedAsset.findFirst({
    where: { acquisitionEntryId: entry.id, voidedAt: null },
    select: { id: true },
  });
  if (acquisition) return FIXED_ASSET_CORRECTION;
  if (entry.sourceKind === "payroll") {
    const retirement = await db.retirementPayment.findUnique({
      where: { journalEntryId: entry.id },
      select: { id: true },
    });
    if (retirement) return "退職手当の支給仕訳は退職手当の画面で確認してください";
    if (owner !== "payroll") return PAYROLL_CORRECTION;
  }
  if (
    owner !== "manual_open_trade" &&
    (entry.sourceKind === "manual" || entry.sourceKind === "wallet_txn")
  ) {
    const [trade, settlement] = await Promise.all([
      db.manualOpenTrade.findUnique({
        where: { journalEntryId: entry.id },
        select: { direction: true },
      }),
      db.manualOpenTradeSettlement.findUnique({
        where: { journalEntryId: entry.id },
        select: { id: true },
      }),
    ]);
    if (trade || settlement) {
      return OPEN_TRADE_CORRECTION;
    }
  }
  if (owner !== "year_end" && isInventoryEntry(entry)) {
    return isMonthlyInventorySource(entry.sourceId) ? MONTHLY_CORRECTION : INVENTORY_CORRECTION;
  }
  if (await isMonthlyDepreciationEntry(db, entry)) {
    return MONTHLY_CORRECTION;
  }
  if (!OWNED_SOURCE_KINDS.has(entry.sourceKind) || entry.sourceKind === owner) return null;
  if (entry.sourceKind === "expense") {
    return EXPENSE_CLAIM_CORRECTION;
  }
  const invoice = entry.sourceId
    ? await db.invoice.findUnique({ where: { id: entry.sourceId }, select: { number: true } })
    : null;
  return invoiceEntryMessage(invoice?.number ?? null);
}

/**
 * Locks the entry, then the fiscal years the void (and the correction) will write to: the
 * original's and the one containing `alsoDate` (the replacement's date), in `start_date` order, so
 * that corrections across two years in opposite directions cannot deadlock. The later locks of
 * `voidJournalEntry` and `postJournalEntry` are re-entrant. Throws when the entry cannot be voided.
 */
export async function lockForReversal(
  tx: Tx,
  entryId: string,
  alsoDate?: CalendarDate,
  owner?: VoidOwnerOptions["owner"],
): Promise<ReversalTarget> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "journal_entry" WHERE "id" = ${entryId} FOR UPDATE`;
  if (locked.length === 0) throw new JournalEntryNotFoundError(entryId);
  const original = await tx.journalEntry.findUniqueOrThrow({
    where: { id: entryId },
    select: {
      id: true,
      status: true,
      kind: true,
      reversalOfId: true,
      entryDate: true,
      fiscalYearId: true,
      sourceKind: true,
      sourceId: true,
    },
  });
  const owned = await ownedEntryProblem(tx, original, owner);
  if (owned) throw new SettingsError(owned);
  const yearIds = new Set([original.fiscalYearId]);
  if (alsoDate !== undefined) {
    const day = toDbDate(alsoDate);
    const containing = await tx.fiscalYear.findMany({
      where: { startDate: { lte: day }, endDate: { gte: day } },
      select: { id: true },
    });
    // No (or an ambiguous) year: the replacement's posting reports it, with its field.
    const [only] = containing;
    if (only && containing.length === 1) yearIds.add(only.id);
  }
  const years = await tx.fiscalYear.findMany({
    where: { id: { in: [...yearIds] } },
    select: { id: true },
    orderBy: [{ startDate: "asc" }, { id: "asc" }],
  });
  for (const year of years) {
    await tx.$queryRaw`SELECT "id" FROM "fiscal_year" WHERE "id" = ${year.id} FOR UPDATE`;
  }
  const fiscalYear = await tx.fiscalYear.findUniqueOrThrow({
    where: { id: original.fiscalYearId },
  });
  const plan = reversalPlan({ ...original, entryDate: fromDbDate(original.entryDate) }, fiscalYear);
  if (plan.blocked || !plan.date) {
    throw new LedgerValidationError([
      plan.blocked ?? { code: "PERIOD_LOCKED", message: "取消できる日付がありません" },
    ]);
  }
  return { date: plan.date, kind: original.kind, accountingMethod: fiscalYear.accountingMethod };
}

/**
 * 取消 (11 §1, §5): the reversing entry is dated on the original's date, or on the first open date
 * when the original's month is closed (`lockedThrough`). The reason is required.
 */
export async function voidJournalEntryWithOpenDate(
  db: Db,
  entryId: string,
  input: VoidEntryInput,
  options: ActorOptions & VoidOwnerOptions,
): Promise<VoidJournalEntryResult> {
  const data = voidEntrySchema.parse(input);
  return runInTransaction(db, async (tx) => {
    if (!options.owner) {
      const allocation = await tx.depositAllocation.findFirst({
        where: { journalEntryId: entryId, statement: { amount: { lt: 0n } } },
      });
      if (allocation) {
        const targets = await requireStatements().lockOutgoingAllocations(
          tx,
          allocation.statementId,
          entryId,
        );
        const reversals = await requireStatements().cancelOutgoingAllocations(
          tx,
          targets,
          data.reason,
          options,
        );
        return {
          voided: await loadStoredEntry(tx, entryId),
          reversal: await loadStoredEntry(tx, reversals.get(entryId)!.id),
        };
      }
    }
    const { date } = await lockForReversal(tx, entryId, undefined, options.owner);
    return voidJournalEntryInTransaction(tx, entryId, {
      reason: data.reason,
      date,
      actor: options.actor,
    });
  });
}

/** A correction keeps the original's kind or becomes one a 伝票 can have (通常・決算整理). */
function assertCorrectionKind(kind: EntryKind, originalKind: EntryKind): void {
  if ((VOUCHER_KINDS as readonly EntryKind[]).includes(kind) || kind === originalKind) return;
  throw new LedgerValidationError([
    {
      code: "INVALID_KIND",
      message: `訂正後の種類は 通常・決算整理 か、元の仕訳と同じ「${ENTRY_KIND_LABELS[originalKind]}」にしてください`,
      field: "replacement.kind",
    },
  ]);
}

export interface CorrectJournalEntryResult extends VoidJournalEntryResult {
  /** The new entry; `voided.replacedById` points to it. */
  replacement: StoredJournalEntry;
}

/**
 * 訂正 (11 §1, §6) in one transaction: 取消 (the reversal, dated like a void) → the replacement,
 * posted as a 伝票 (`sourceKind = manual`, its date as given: a closed date is rejected; its kind
 * 通常・決算整理 or the original's; unchanged rows keep the original's tax) → the original's
 * `replacedById`. The audit log gets the two rows of the void, the replacement's posting and
 * `journal_entry.correct` with the reason. Field errors of the replacement are `replacement.<field>`.
 */
export async function correctJournalEntry(
  db: Db,
  entryId: string,
  input: CorrectEntryInput,
  options: ActorOptions,
): Promise<CorrectJournalEntryResult> {
  const data = correctEntrySchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const target = await lockForReversal(tx, entryId, data.replacement.entryDate);
    if (await tx.expenseSchedule.count({ where: { paymentLine: { journalEntryId: entryId } } }))
      throw new SettingsError("期間按分の取引は取り消してから登録し直してください");
    assertCorrectionKind(data.replacement.kind, target.kind);
    return replaceJournalEntry(tx, entryId, target.date, data.reason, options, async (original) => {
      try {
        return await postVoucherInTransaction(
          tx,
          data.replacement,
          options,
          {
            accountingMethod: target.accountingMethod,
            lines: original.lines,
          },
          true,
        );
      } catch (error) {
        if (error instanceof LedgerValidationError) {
          throw withFields(error, (item) => {
            const field = voucherField(item);
            return field ? `replacement.${field}` : undefined;
          });
        }
        throw error;
      }
    });
  });
}

export async function replaceJournalEntry(
  tx: Tx,
  entryId: string,
  date: CalendarDate,
  reason: string,
  options: ActorOptions & CarriedOpeningOptions,
  postReplacement: (voided: StoredJournalEntry) => Promise<StoredJournalEntry>,
): Promise<CorrectJournalEntryResult> {
  const previousNumber = await tx.externalDocumentNumber.findUnique({ where: { entryId } });
  const { voided, reversal } = await voidJournalEntryInTransaction(tx, entryId, {
    reason,
    date,
    actor: options.actor,
    carriedOpening: options.carriedOpening,
  });
  const replacement = await postReplacement(voided);
  if (previousNumber) {
    const { entryId: _original, voidedAt: _voided, ...use } = previousNumber;
    await saveExternalDocumentNumber(
      tx,
      {
        use: {
          ...use,
          amount: sum(
            replacement.lines.filter((line) => line.side === "debit").map((line) => line.amount),
          ),
        },
        duplicateEntryId: null,
        reason: null,
      },
      replacement.id,
      options.actor,
    );
  }
  await tx.journalEntry.update({ where: { id: entryId }, data: { replacedById: replacement.id } });
  await appendAuditLog(tx, {
    actor: options.actor,
    action: "journal_entry.correct",
    entity: "journal_entry",
    entityId: entryId,
    before: { replacedById: null },
    after: { replacedById: replacement.id },
    reason,
  });
  return { voided: await loadStoredEntry(tx, entryId), reversal, replacement };
}

const bulkChangeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("account"),
    from: idField("変更元の科目"),
    to: idField("変更先の科目"),
  }),
  z.object({ kind: z.literal("segment"), to: idField("セグメント") }),
  z.object({ kind: z.literal("tag"), to: idField("タグ") }),
  z.object({ kind: z.literal("partner"), to: idField("取引先") }),
  z.object({
    kind: z.literal("tax"),
    from: taxCategoryCodeField("変更元の税区分"),
    to: taxCategoryCodeField("変更先の税区分"),
  }),
]);
const bulkCorrectionSchema = z.object({
  ids: z.array(idField("取引")).min(1).max(50),
  change: bulkChangeSchema,
  reason: voidEntrySchema.shape.reason,
});
export type BulkCorrectionInput = z.input<typeof bulkCorrectionSchema>;

export interface BulkCorrectionPreview {
  count: number;
  amount: bigint;
  destination: string;
  excluded: { reason: string; count: number }[];
  taxChanges: { before: string; after: string; count: number }[];
}

type TaxAccountCode = typeof INPUT_TAX_ACCOUNT_CODE | typeof OUTPUT_TAX_ACCOUNT_CODE;
type BulkTaxLine = Pick<JournalLineInput, "side" | "taxAmount" | "taxCategoryCode"> & {
  taxCategory: { direction: TaxDirection };
};

function taxAccountFor(direction: TaxDirection): TaxAccountCode | null {
  if (direction === "purchase") return INPUT_TAX_ACCOUNT_CODE;
  if (direction === "sales") return OUTPUT_TAX_ACCOUNT_CODE;
  return null;
}

export function storedTaxShare(line: BulkTaxLine, date: CalendarDate, rules: TaxRateRule[]): Money {
  if (line.taxAmount === 0n || !taxAccountFor(line.taxCategory.direction)) return 0n;
  const rule = resolveTaxRule(line.taxCategoryCode, date, rules);
  if (!rule) {
    throw new SettingsError(`元の税区分の税率が ${displayDate(date)} に設定されていません`);
  }
  return (line.taxAmount * BigInt(rule.deductiblePercent ?? 100)) / 100n;
}

function exclusiveTaxCorrection(
  originals: readonly (BulkTaxLine & { amount: Money; account: { code: string } })[],
  date: CalendarDate,
  taxRules: TaxRateRule[],
  taxAccounts: ReadonlyMap<string, string>,
  entryNo: number,
) {
  const changes = new Map<string, { side: Side; code: TaxAccountCode; delta: Money }>();
  function add(side: Side, code: TaxAccountCode | null, delta: Money) {
    if (!code || delta === 0n) return;
    const key = `${side}:${code}`;
    changes.set(key, { side, code, delta: (changes.get(key)?.delta ?? 0n) + delta });
  }

  return {
    split(
      line: BulkTaxLine & { amount: Money },
      tax: { code: string; direction: TaxDirection },
      targetDate = date,
    ) {
      const oldShare = storedTaxShare(line, date, taxRules);
      const adjusted = splitTaxInclusive(line.amount + oldShare, tax.code, targetDate, {
        accountingMethod: "tax_exclusive",
        taxRules,
      });
      add(line.side, taxAccountFor(line.taxCategory.direction), -oldShare);
      add(line.side, taxAccountFor(tax.direction), adjusted.taxLineAmount);
      return { amount: adjusted.amount, taxAmount: adjusted.taxAmount };
    },
    apply(lines: JournalLineInput[]): JournalLineInput[] {
      if (changes.size === 0) return lines;
      const amounts = new Map<number, Money>();
      const added: JournalLineInput[] = [];
      for (const { side, code, delta } of changes.values()) {
        const existing = originals.flatMap((line, index) =>
          line.side === side && line.account.code === code ? [index] : [],
        );
        const [index] = existing;
        const current = index === undefined ? null : originals[index];
        const expected = sum(
          originals.flatMap((line) =>
            line.side === side && taxAccountFor(line.taxCategory.direction) === code
              ? [storedTaxShare(line, date, taxRules)]
              : [],
          ),
        );
        const amount = expected + delta;
        // A manually composed tax line may cover other entries or carry its own allocation.
        const originalTaxLine = index === undefined ? null : lines[index];
        if (
          existing.length > 1 ||
          (current?.amount ?? 0n) !== expected ||
          amount < 0n ||
          (originalTaxLine && originalTaxLine.taxCategoryCode !== "na")
        ) {
          throw new SettingsError(
            `No. ${entryNo} の消費税の内訳は、個別に確認して訂正してください`,
          );
        }
        if (delta === 0n) continue;
        if (index !== undefined) {
          amounts.set(index, amount);
          continue;
        }
        const accountId = taxAccounts.get(code);
        if (!accountId) throw new SettingsError("設定で仮受・仮払消費税の科目を有効にしてください");
        added.push({ side, accountId, amount, taxCategoryCode: "na", taxAmount: 0n });
      }
      return lines
        .flatMap((line, index) => {
          const amount = amounts.get(index);
          return amount === undefined ? [line] : amount === 0n ? [] : [{ ...line, amount }];
        })
        .concat(added);
    },
  };
}

/**
 * Reuses the tax split of bulk corrections to preserve the original gross amount on a copy. The tax
 * categories are those of the copy's date (02 §3).
 */
export async function previewVoucherCopyTax(
  db: Db,
  original: {
    entryDate: CalendarDate;
    no: number;
    accountingMethod: AccountingMethod;
    lines: readonly JournalLineInput[];
  },
  targetDate: CalendarDate,
): Promise<{ lines: readonly JournalLineInput[]; review: boolean }> {
  if (targetDate === original.entryDate) return { lines: original.lines, review: false };
  const taxRules = await loadTaxRules(db);
  const accounts = await db.account.findMany({
    where: {
      OR: [
        { id: { in: original.lines.map((line) => line.accountId) } },
        { code: { in: [INPUT_TAX_ACCOUNT_CODE, OUTPUT_TAX_ACCOUNT_CODE] }, isActive: true },
      ],
    },
    select: { id: true, code: true, isActive: true },
  });
  const codeById = new Map(accounts.map(({ id, code }) => [id, code]));
  const changed = new Map<JournalLineInput, string>();
  for (const line of original.lines) {
    if (getTaxCategory(line.taxCategoryCode)?.kind !== "taxable") continue;
    const code = taxCategoryCodeOn(line.taxCategoryCode, {
      date: targetDate,
      origin: original.entryDate,
      accountCode: codeById.get(line.accountId),
    });
    const before = resolveTaxRule(line.taxCategoryCode, original.entryDate, taxRules);
    const after = resolveTaxRule(code, targetDate, taxRules);
    if (
      before?.ratePercent !== after?.ratePercent ||
      before?.deductiblePercent !== after?.deductiblePercent
    )
      changed.set(line, code);
  }
  if (!changed.size) return { lines: original.lines, review: false };
  const target = await db.fiscalYear.findFirst({
    where: { startDate: { lte: toDbDate(targetDate) }, endDate: { gte: toDbDate(targetDate) } },
    select: { accountingMethod: true },
  });
  if (!target || target.accountingMethod !== original.accountingMethod) {
    return { lines: original.lines, review: true };
  }
  try {
    if (target.accountingMethod === "tax_inclusive") {
      const lines = original.lines.map((line) => {
        const taxCategoryCode = changed.get(line);
        return taxCategoryCode
          ? {
              ...line,
              taxCategoryCode,
              taxAmount: splitTaxInclusive(line.amount, taxCategoryCode, targetDate, {
                accountingMethod: target.accountingMethod,
                taxRules,
              }).taxAmount,
            }
          : line;
      });
      return { lines, review: false };
    }
    const taxAccounts = new Map(
      accounts.filter(({ isActive }) => isActive).map(({ code, id }) => [code, id]),
    );
    const source = original.lines.map((line) => ({
      ...line,
      changedTo: changed.get(line),
      account: { code: codeById.get(line.accountId) ?? "" },
      taxCategory: {
        direction: getTaxCategory(line.taxCategoryCode)?.direction ?? ("none" as const),
      },
    }));
    const vat = exclusiveTaxCorrection(
      source,
      original.entryDate,
      taxRules,
      taxAccounts,
      original.no,
    );
    const lines = vat.apply(
      source.map(({ changedTo, ...line }) =>
        changedTo
          ? {
              ...line,
              taxCategoryCode: changedTo,
              ...vat.split(
                line,
                { code: changedTo, direction: line.taxCategory.direction },
                targetDate,
              ),
            }
          : line,
      ),
    );
    return { lines, review: false };
  } catch (error) {
    if (!(error instanceof SettingsError || error instanceof LedgerValidationError)) throw error;
    return { lines: original.lines, review: true };
  }
}

export function inclusiveCorrectionTax(
  amount: Money,
  code: string,
  date: CalendarDate,
  rules: TaxRateRule[],
) {
  const taxAmount = voucherLineTaxAmount(amount, code, date, "tax_inclusive", rules);
  if (taxAmount === null) throw new SettingsError("税率の設定なし");
  return { amount, taxAmount };
}

export function bulkTaxFitsAccount(
  account: Omit<EntryAccount, "name">,
  direction: TaxDirection,
  walletAccountIds: ReadonlySet<string>,
): boolean {
  if (direction === "none") return true;
  if (direction === "sales") return allowedSimpleEntryAccount(account, "income", walletAccountIds);
  if (!allowedSimpleEntryAccount(account, "expense", walletAccountIds)) return false;
  // 支出には返済も含む。仕入の対象は費用と、仕入を既定に持つ資産だけ。
  return (
    account.kind === "expense" ||
    (account.kind === "asset" &&
      getTaxCategory(account.defaultTaxCategoryCode ?? "na")?.direction === "purchase")
  );
}

/** The destination account's tax category on the entry's date; the recorded food rate stays. */
function accountTaxOn(
  account: { code: string; defaultTaxCategoryCode: string | null } | null,
  recorded: string,
  date: CalendarDate,
): string {
  const code = taxCategoryCodeOn(account?.defaultTaxCategoryCode ?? "na", {
    date,
    origin: "default",
    accountCode: account?.code,
  });
  return differsOnlyInFoodRate(code, recorded) ? recorded : code;
}

async function loadBulkCorrection(db: Db, input: z.output<typeof bulkCorrectionSchema>) {
  if (new Set(input.ids).size !== input.ids.length) {
    throw new SettingsError("同じ取引が複数選ばれています。選択をやり直してください");
  }
  const rows = await db.journalEntry.findMany({
    where: { id: { in: input.ids } },
    orderBy: { id: "asc" },
    include: {
      ...bulkEligibilityInclude,
      fiscalYear: true,
      lines: {
        orderBy: { lineNo: "asc" },
        include: {
          expenseSchedule: { select: { id: true } },
          account: {
            select: {
              id: true,
              code: true,
              kind: true,
              isCashLike: true,
              defaultTaxCategoryCode: true,
            },
          },
          taxCategory: { select: { name: true, direction: true } },
          memoTags: { select: { memoTagId: true } },
        },
      },
    },
  });
  if (rows.length !== input.ids.length) throw new SettingsError("選んだ取引が見つかりません");
  for (const row of rows) {
    if (await isCarriedOpening(db, row, fromDbDate(row.entryDate)))
      throw new SettingsError(CARRIED_OPENING_CORRECTION);
  }
  const { change } = input;
  const changesTax = change.kind === "tax" || change.kind === "account";
  const [destination, taxRules, taxAccounts, wallets] = await Promise.all([
    change.kind === "account"
      ? db.account.findFirst({
          where: { id: change.to, isActive: true },
          include: { defaultTaxCategory: true },
        })
      : change.kind === "partner"
        ? db.partner.findFirst({ where: { id: change.to, isActive: true } })
        : change.kind === "tax"
          ? db.taxCategory.findFirst({ where: { code: change.to, isActive: true } })
          : change.kind === "segment"
            ? db.segment.findFirst({ where: { id: change.to, isActive: true } })
            : db.memoTag.findFirst({ where: { id: change.to, isActive: true } }),
    changesTax ? loadTaxRules(db) : [],
    changesTax && rows.some((row) => row.fiscalYear.accountingMethod === "tax_exclusive")
      ? db.account.findMany({
          where: {
            code: { in: [INPUT_TAX_ACCOUNT_CODE, OUTPUT_TAX_ACCOUNT_CODE] },
            isActive: true,
          },
          select: { code: true, id: true },
        })
      : [],
    change.kind === "tax"
      ? db.wallet.findMany({ select: { accountId: true, isActive: true } })
      : [],
  ]);
  const walletAccountIds = walletAccountIdsOf(wallets);
  const taxAccountsByCode = new Map(taxAccounts.map(({ code, id }) => [code, id]));
  if (!destination) throw new SettingsError("変更先を選び直してください");
  const account = "defaultTaxCategory" in destination ? destination : null;
  if (change.kind === "account" && change.from === change.to) {
    throw new SettingsError("変更先は元と異なる科目を選んでください");
  }
  if (change.kind === "tax" && change.from === change.to)
    throw new SettingsError("変更先は元と異なる税区分を選んでください");
  const taxChanges = new Map<string, BulkCorrectionPreview["taxChanges"][number]>();
  const excluded = new Map<string, number>();
  const plans: {
    id: string;
    fiscalYearId: string;
    amount: Money;
    replacement: JournalEntryInput;
  }[] = [];
  for (const row of rows) {
    const date = fromDbDate(row.entryDate);
    const blocked = bulkBlockedReason(row, date);
    if (blocked) throw new SettingsError(`No. ${row.no} は選べません。${blocked.message}`);
    const changes = new Map<string, BulkCorrectionPreview["taxChanges"][number]>();
    let affected = false;
    let amount = 0n;
    const method = row.fiscalYear.accountingMethod;
    const vat =
      changesTax && method === "tax_exclusive"
        ? exclusiveTaxCorrection(row.lines, date, taxRules, taxAccountsByCode, row.no)
        : null;
    try {
      const lines = row.lines.map((line) => {
        if (line.side === "debit") amount += line.amount;
        const entryLine = { ...line, memoTagIds: line.memoTags.map((tag) => tag.memoTagId) };
        if (change.kind === "tag" && !entryLine.memoTagIds.includes(change.to)) {
          affected = true;
          return { ...entryLine, memoTagIds: [...entryLine.memoTagIds, change.to] };
        }
        if (change.kind === "segment" && PROFIT_AND_LOSS.has(line.account.kind)) {
          affected ||= line.segmentId !== change.to;
          return { ...entryLine, segmentId: change.to };
        }
        if (change.kind === "partner") {
          affected ||= line.partnerId !== change.to;
          return { ...entryLine, partnerId: change.to };
        }
        if (change.kind === "account" && line.accountId !== change.from) return entryLine;
        if (change.kind === "tax" && line.taxCategoryCode !== change.from) return entryLine;
        if (!changesTax) return entryLine;
        if (
          [INPUT_TAX_ACCOUNT_CODE, OUTPUT_TAX_ACCOUNT_CODE].some(
            (code) => line.account.code === code || account?.code === code,
          )
        ) {
          if (change.kind === "tax") return entryLine;
          throw new SettingsError("仮受・仮払消費税の科目は個別に訂正してください");
        }
        const taxCategory =
          change.kind === "tax"
            ? getTaxCategory(change.to)
            : getTaxCategory(accountTaxOn(account, line.taxCategoryCode, date));
        if (!taxCategory) throw new SettingsError("対象外の税区分が設定されていません");
        if (
          change.kind === "tax" &&
          !bulkTaxFitsAccount(line.account, taxCategory.direction, walletAccountIds)
        )
          return entryLine;
        const split =
          line.taxCategoryCode === taxCategory.code
            ? { amount: line.amount, taxAmount: line.taxAmount }
            : (vat?.split(line, taxCategory) ??
              inclusiveCorrectionTax(line.amount, taxCategory.code, date, taxRules));
        affected = true;
        changes.set(line.taxCategoryCode, {
          before: line.taxCategory.name,
          after: taxCategory.name,
          count: 1,
        });
        return {
          ...entryLine,
          ...split,
          taxCategoryCode: taxCategory.code,
          ...(account
            ? {
                accountId: account.id,
                subAccountId: null,
                segmentId: line.segmentId ?? account.defaultSegmentId,
              }
            : {}),
        };
      });
      if (!affected) throw new SettingsError("変更対象なし");
      const replacement: JournalEntryInput = {
        entryDate: date,
        description: row.description,
        kind: row.kind,
        sourceKind: "manual",
        lines: vat?.apply(lines) ?? lines,
      };
      if (change.kind === "tax" || change.kind === "partner") {
        assertValidEntry(
          replacement,
          await loadValidationContext(db, row.fiscalYear, [replacement]),
        );
        assertBookOnlyPurchases(
          row.fiscalYear,
          replacement,
          await loadBookOnlyContext(db, row.fiscalYear, [replacement]),
        );
      }
      plans.push({ id: row.id, fiscalYearId: row.fiscalYearId, amount, replacement });
      for (const [code, change] of changes) {
        taxChanges.set(code, { ...change, count: (taxChanges.get(code)?.count ?? 0) + 1 });
      }
    } catch (error) {
      if (change.kind !== "tax" && change.kind !== "partner") throw error;
      if (!(error instanceof SettingsError || error instanceof LedgerValidationError)) throw error;
      const reason = error.message.replace(/^No. \d+ の/, "").replace(/^\d+ 行目の/, "");
      excluded.set(reason, (excluded.get(reason) ?? 0) + 1);
    }
  }
  const preview: BulkCorrectionPreview = {
    count: plans.length,
    amount: sum(plans.map((plan) => plan.amount)),
    destination: destination.name,
    taxChanges: [...taxChanges.values()],
    excluded: [...excluded].map(([reason, count]) => ({ reason, count })),
  };
  return { plans, preview };
}

export async function previewBulkCorrection(
  db: Db,
  values: unknown,
): Promise<BulkCorrectionPreview> {
  return (await loadBulkCorrection(db, bulkCorrectionSchema.parse(values))).preview;
}

export async function correctJournalEntries(
  db: Db,
  values: unknown,
  options: ActorOptions & { expected?: BulkCorrectionPreview },
): Promise<CorrectJournalEntryResult[]> {
  const input = bulkCorrectionSchema.parse(values);
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "journal_entry" WHERE "id" IN (${Prisma.join(input.ids)})
      ORDER BY "id" FOR UPDATE
    `;
    await tx.$queryRaw`
      SELECT "id" FROM "fiscal_year"
      WHERE "id" IN (SELECT "fiscal_year_id" FROM "journal_entry" WHERE "id" IN (${Prisma.join(input.ids)}))
      ORDER BY "start_date", "id" FOR UPDATE
    `;
    const { plans, preview } = await loadBulkCorrection(tx, input);
    if (
      options.expected &&
      (options.expected.count !== preview.count ||
        options.expected.amount !== preview.amount ||
        options.expected.destination !== preview.destination ||
        JSON.stringify(options.expected.excluded) !== JSON.stringify(preview.excluded) ||
        JSON.stringify(options.expected.taxChanges) !== JSON.stringify(preview.taxChanges))
    )
      throw new SettingsError("取引または設定が変わりました。内容を確認し直してください");
    if (!plans.length) throw new SettingsError("変更対象なし");
    const results: CorrectJournalEntryResult[] = [];
    for (const plan of plans) {
      results.push(
        await replaceJournalEntry(
          tx,
          plan.id,
          plan.replacement.entryDate,
          input.reason,
          options,
          () =>
            postJournalEntryInTransaction(
              tx,
              { ...plan.replacement, fiscalYearId: plan.fiscalYearId },
              options,
            ),
        ),
      );
    }
    return results;
  });
}

// ---------------------------------------------------------------------------
// Reads: the list (仕訳帳)
// ---------------------------------------------------------------------------

export const ENTRY_PAGE_SIZE = 50;

/** The filters of the list; left out = not narrowed (`status` defaults to 登録済み). */
export type JournalEntryFilters = Partial<Omit<EntriesFilter, "page">>;

export interface EntrySideSummary {
  /** The first line on the side. */
  accountName: string;
  subAccountName: string | null;
  /** Further lines on the same side (「ほか n 行」). */
  others: number;
}

export interface JournalEntryListRow {
  id: string;
  fiscalYearNo: number;
  no: number;
  entryDate: CalendarDate;
  description: string;
  kind: EntryKind;
  sourceKind: SourceKind;
  status: EntryStatus;
  debit: EntrySideSummary | null;
  credit: EntrySideSummary | null;
  /** The debit total. */
  amount: Money;
  /** The segment of the revenue and expense lines: the first one, `others` when there are more. */
  segment: { name: string; others: boolean } | null;
  /** Set on a reversal: the entry it cancels. */
  reversalOf: { id: string; no: number } | null;
  /** Set on a corrected entry: its replacement. */
  replacedBy: { id: string; no: number } | null;
  /** On or before the fiscal year's close (締め済み). */
  isLocked: boolean;
  bulkBlockedReason: { label: string; message: string } | null;
  accountIds: string[];
}

export interface JournalEntryPage {
  rows: JournalEntryListRow[];
  /** Entries matching the filters (all pages). */
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  totals?: JournalEntryTotals;
}

export type JournalEntryTotals =
  | { revenue: Money; expense: Money; difference: Money }
  | { debit: Money; credit: Money; difference: Money };

// Keep the paths and the void checks in sync with loadReportEvidence.
const activeDocument = { status: { not: "voided" } } as const;
const activeLink = { document: activeDocument };
const hasEvidence: Prisma.JournalEntryWhereInput = {
  OR: [
    { documentLinks: { some: activeLink } },
    { walletTransactions: { some: { documentLinks: { some: activeLink } } } },
    { invoices: { some: { documentLinks: { some: activeLink } } } },
    { invoices: { some: { pdfDocument: activeDocument } } },
    { saleReceipts: { some: { voidedAt: null, pdfDocument: activeDocument } } },
    { payables: { some: activeDocument } },
  ],
};

async function entriesWhere(
  db: Db,
  filters: JournalEntryFilters,
  options: PayrollVisibility,
): Promise<Prisma.JournalEntryWhereInput> {
  const and: Prisma.JournalEntryWhereInput[] = [];
  if (filters.from || filters.to) {
    and.push({
      entryDate: {
        ...(filters.from ? { gte: toDbDate(filters.from) } : {}),
        ...(filters.to ? { lte: toDbDate(filters.to) } : {}),
      },
    });
  }
  // 登録済み: the entries in force (no reversals). 取消済み: the voided entries and the reversals
  // that cancel them, side by side. すべて: everything.
  const status = filters.status ?? "posted";
  if (status === "posted") and.push({ status: "posted", kind: { not: "reversal" } });
  if (status === "voided") and.push({ OR: [{ status: "voided" }, { kind: "reversal" }] });
  if (filters.account) and.push({ lines: { some: { accountId: filters.account } } });
  if (filters.partner) and.push({ lines: { some: { partnerId: filters.partner } } });
  if (filters.segment) and.push({ lines: { some: { segmentId: filters.segment } } });
  if (filters.tag) {
    and.push({ lines: { some: { memoTags: { some: { memoTagId: filters.tag } } } } });
  }
  if (filters.evidence === "present") and.push(hasEvidence);
  if (filters.evidence === "missing") {
    and.push({
      status: "posted",
      kind: "normal",
      sourceKind: { notIn: ["payroll", "fixed_asset", "year_end", "system"] },
      lines: {
        some: {
          account: { OR: [{ kind: { in: ["revenue", "expense"] } }, { group: "fixed_assets" }] },
        },
      },
      NOT: hasEvidence,
    });
  }
  if (filters.q) {
    const scope = await payrollSearchScope(db, options);
    const visible = scope.visible
      ? { OR: [{ sourceKind: { not: "payroll" as const } }, { id: { in: scope.visible } }] }
      : {};
    const externalNumber = normalizeEvidenceNumber(filters.q);
    const amount = parseYenInput(filters.q);
    const amounts =
      amount === null
        ? []
        : await db.$queryRaw<{ id: string }[]>`
      SELECT journal_entry_id AS id
      FROM journal_line
      WHERE side = 'debit'
      GROUP BY journal_entry_id
      HAVING SUM(amount) = ${amount}
    `;
    and.push({
      OR: [
        { ...visible, description: { contains: filters.q, mode: "insensitive" } },
        ...(externalNumber
          ? [
              {
                externalDocumentNumber: {
                  is: {
                    OR: [
                      { number: { contains: externalNumber } },
                      { reference: { contains: externalNumber } },
                    ],
                  },
                },
              },
            ]
          : []),
        {
          ...visible,
          lines: { some: { description: { contains: filters.q, mode: "insensitive" } } },
        },
        { lines: { some: { partner: { name: { contains: filters.q, mode: "insensitive" } } } } },
        ...(amounts.length ? [{ id: { in: amounts.map(({ id }) => id) } }] : []),
      ],
    });
  }
  return { AND: and };
}

const bulkEligibilityInclude = {
  expensePostings: { select: { scheduleId: true }, take: 1 },
  acquiredAssets: { where: { voidedAt: null }, select: { id: true }, take: 1 },
  manualOpenTrade: { select: { id: true } },
  manualTradeSettlement: { select: { id: true } },
} as const;

const listInclude = {
  ...bulkEligibilityInclude,
  fiscalYear: true,
  reversalOf: { select: { id: true, no: true } },
  replacedBy: { select: { id: true, no: true } },
  lines: {
    orderBy: { lineNo: "asc" },
    select: {
      side: true,
      accountId: true,
      amount: true,
      expenseSchedule: { select: { id: true } },
      account: { select: { name: true, kind: true, code: true } },
      subAccount: { select: { name: true } },
      segment: { select: { name: true } },
    },
  },
} as const;

type ListRow = Prisma.JournalEntryGetPayload<{ include: typeof listInclude }>;
type ListLine = ListRow["lines"][number];

const PROFIT_AND_LOSS: ReadonlySet<AccountKind> = new Set(["revenue", "expense"]);

function sideSummary(lines: ListLine[], side: Side): EntrySideSummary | null {
  const onSide = lines.filter((line) => line.side === side);
  const [first] = onSide;
  if (!first) return null;
  return {
    accountName: first.account.name,
    subAccountName: first.subAccount?.name ?? null,
    others: onSide.length - 1,
  };
}

function segmentSummary(lines: ListLine[]): JournalEntryListRow["segment"] {
  const names = [
    ...new Set(
      lines.flatMap((line) =>
        PROFIT_AND_LOSS.has(line.account.kind) && line.segment ? [line.segment.name] : [],
      ),
    ),
  ];
  const [first] = names;
  return first ? { name: first, others: names.length > 1 } : null;
}

function bulkBlockedReason(
  row: Pick<ListRow, "status" | "kind" | "fiscalYear" | "sourceKind"> & {
    lines: { account: { code: string }; expenseSchedule: { id: string } | null }[];
  } & Prisma.JournalEntryGetPayload<{ include: typeof bulkEligibilityInclude }>,
  date: CalendarDate,
): JournalEntryListRow["bulkBlockedReason"] {
  if (isLocked(date, toFiscalYearContext(row.fiscalYear)))
    return { label: "締め済み", message: "締めた期間" };
  const plan = reversalPlan({ ...row, entryDate: date }, row.fiscalYear);
  if (plan.blocked)
    return {
      label:
        row.status === "voided" || row.kind === "reversal"
          ? ""
          : row.fiscalYear.status === "closing"
            ? "決算整理中"
            : "締め済み",
      message: plan.blocked.message,
    };
  if (row.lines.some((line) => line.expenseSchedule))
    return { label: "前払費用", message: "前払費用の取引は一括訂正できません" };
  const monthly = { label: "月次の計上", message: MONTHLY_CORRECTION };
  if (row.expensePostings.length) return monthly;
  if (row.acquiredAssets.length > 0) return { label: "固定資産", message: FIXED_ASSET_CORRECTION };
  if (row.manualOpenTrade || row.manualTradeSettlement)
    return { label: "掛の取引", message: OPEN_TRADE_CORRECTION };
  if (row.sourceKind === "payroll")
    return { label: SOURCE_KIND_LABELS[row.sourceKind], message: PAYROLL_CORRECTION };
  if (row.sourceKind === "expense") return { label: "立替精算", message: EXPENSE_CLAIM_CORRECTION };
  if (
    row.sourceKind === "fixed_asset" &&
    row.kind === "normal" &&
    row.lines.some((line) => line.account.code === DEPRECIATION_EXPENSE_CODE)
  )
    return monthly;
  if (isInventoryEntry(row))
    return isMonthlyInventorySource(row.sourceId)
      ? monthly
      : { label: "棚卸", message: INVENTORY_CORRECTION };
  return row.sourceKind === "invoice"
    ? { label: "請求書", message: invoiceEntryMessage(null) }
    : null;
}

function toListRow(row: ListRow): JournalEntryListRow {
  const entryDate = fromDbDate(row.entryDate);
  const lockedThrough = fromDbDateOrNull(row.fiscalYear.lockedThrough);
  return {
    id: row.id,
    fiscalYearNo: row.fiscalYear.no,
    no: row.no,
    entryDate,
    description: row.description,
    kind: row.kind,
    sourceKind: row.sourceKind,
    status: row.status,
    debit: sideSummary(row.lines, "debit"),
    credit: sideSummary(row.lines, "credit"),
    amount: row.lines.reduce(
      (total, line) => (line.side === "debit" ? total + line.amount : total),
      0n,
    ),
    segment: segmentSummary(row.lines),
    reversalOf: row.reversalOf,
    replacedBy: row.replacedBy,
    isLocked: lockedThrough !== null && entryDate <= lockedThrough,
    bulkBlockedReason: bulkBlockedReason(row, entryDate),
    accountIds: [...new Set(row.lines.map((line) => line.accountId))],
  };
}

// Each filter selects entries independently. Within those entries only the matching
// lines contribute, including unassigned lines for a selected partner.
async function journalEntryTotals(
  db: Db,
  filters: JournalEntryFilters,
  where: Prisma.JournalEntryWhereInput,
  ids: string[] | null,
): Promise<JournalEntryTotals> {
  const { account, segment, tag, partner } = filters;
  const selected = account
    ? await db.account.findUnique({
        where: { id: account },
        select: { kind: true },
      })
    : null;
  const kinds: AccountKind[] = selected ? [selected.kind] : ["revenue", "expense"];
  const sums = new Map<AccountKind, { debit: Money; credit: Money }>();
  for (const kind of kinds) {
    if (kind === "internal") continue;
    const sides = { debit: 0n, credit: 0n };
    if (ids) {
      // Keep the entire filtered set in one bind parameter, even across many pages.
      const rows = await db.$queryRaw<{ side: Side; amount: string }[]>`
        SELECT l.side, SUM(l.amount)::text AS amount
        FROM journal_line l JOIN journal_entry e ON e.id = l.journal_entry_id
        JOIN account a ON a.id = l.account_id
        WHERE l.journal_entry_id = ANY(${ids}::text[]) AND e.kind <> 'closing'
          AND a.kind = ${kind}::account_kind
          ${account ? Prisma.sql`AND l.account_id = ${account}` : Prisma.empty}
          ${segment ? Prisma.sql`AND l.segment_id = ${segment}` : Prisma.empty}
          ${partner ? Prisma.sql`AND (l.partner_id IS NULL OR l.partner_id = ${partner})` : Prisma.empty}
          ${
            tag
              ? Prisma.sql`AND EXISTS (SELECT 1 FROM journal_line_memo_tag t
            WHERE t.journal_line_id = l.id AND t.memo_tag_id = ${tag})`
              : Prisma.empty
          }
        GROUP BY l.side
      `;
      for (const row of rows) sides[row.side] = BigInt(row.amount);
    } else {
      const rows = await db.journalLine.groupBy({
        by: ["side"],
        where: {
          journalEntry: { AND: [where, { kind: { not: "closing" } }] },
          accountId: account || undefined,
          account: { kind },
          segmentId: segment || undefined,
          memoTags: tag ? { some: { memoTagId: tag } } : undefined,
          OR: partner ? [{ partnerId: null }, { partnerId: partner }] : undefined,
        },
        _sum: { amount: true },
      });
      for (const row of rows) sides[row.side] = row._sum.amount ?? 0n;
    }
    sums.set(kind, sides);
  }
  const net = (kind: AccountKind) => {
    const { debit, credit } = sums.get(kind) ?? { debit: 0n, credit: 0n };
    return normalSide(kind) === "debit" ? debit - credit : credit - debit;
  };
  if (selected)
    return {
      ...(sums.get(selected.kind) ?? { debit: 0n, credit: 0n }),
      difference: net(selected.kind),
    };
  const revenue = net("revenue");
  const expense = net("expense");
  return { revenue, expense, difference: revenue - expense };
}

const journalOrder = [{ entryDate: "desc" }, { no: "desc" }, { id: "desc" }] as const;

async function entriesInRange(
  db: Db,
  where: Prisma.JournalEntryWhereInput,
  filters: JournalEntryFilters,
) {
  const minimum = filters.minimum ?? null;
  const maximum = filters.maximum ?? null;
  if (minimum === null && maximum === null) return null;
  if (minimum !== null && maximum !== null && minimum > maximum) return [];
  const candidates = await db.journalEntry.findMany({
    where,
    select: { id: true },
    orderBy: [...journalOrder],
  });
  const ids = candidates.map(({ id }) => id);
  if (!ids.length) return [];
  const matches = await db.$queryRaw<{ id: string }[]>`
    SELECT journal_entry_id AS id FROM journal_line
    WHERE journal_entry_id = ANY(${ids}::text[]) AND side = 'debit'
    GROUP BY journal_entry_id
    HAVING SUM(amount) >= ${minimum ?? 0n}
      ${maximum === null ? Prisma.empty : Prisma.sql`AND SUM(amount) <= ${maximum}`}
  `;
  const selected = new Set(matches.map(({ id }) => id));
  return ids.filter((id) => selected.has(id));
}

/** The journal (仕訳帳, 11 §3): newest date first, then the highest number, `pageSize` (50) per page.
 * A page past the end shows the last page.
 */
export async function listJournalEntries(
  db: Db,
  filters: JournalEntryFilters,
  page = 1,
  options: PayrollVisibility & { pageSize?: number; includeTotals?: boolean } = {},
): Promise<JournalEntryPage> {
  const pageSize = options.pageSize ?? ENTRY_PAGE_SIZE;
  const where = await entriesWhere(db, filters, options);
  const ids = await entriesInRange(db, where, filters);
  const total = ids?.length ?? (await db.journalEntry.count({ where }));
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, Math.trunc(page)), pageCount);
  const offset = (current - 1) * pageSize;
  const rows = total
    ? await journalListRows(
        db,
        ids ? { id: { in: ids.slice(offset, offset + pageSize) } } : where,
        pageSize,
        options,
        ids ? 0 : offset,
      )
    : [];
  const result: JournalEntryPage = { rows, total, page: current, pageSize, pageCount };
  if (options.includeTotals && total && (filters.status ?? "posted") === "posted") {
    result.totals = await journalEntryTotals(db, filters, where, ids);
  }
  return result;
}

/** The API cursor must still match the same filters, including visibility. */
export async function listJournalEntriesAfter(
  db: Db,
  filters: Omit<JournalEntryFilters, "minimum" | "maximum" | "evidence">,
  options: PayrollVisibility & { ids?: string[]; after?: string; take: number },
) {
  const where = await entriesWhere(db, filters, options);
  if (options.ids) where.id = { in: options.ids };
  if (
    !options.payrollDetail &&
    (filters.account !== undefined || filters.partner !== undefined || options.ids)
  )
    where.sourceKind = { not: "payroll" };
  if (options.after !== undefined) {
    const cursor = await db.journalEntry.findFirst({
      where: { AND: [where, { id: options.after }] },
      select: { entryDate: true, no: true, id: true },
    });
    if (!cursor) return null;
    const { entryDate, no, id } = cursor;
    const before = [
      { entryDate: { lt: entryDate } },
      { entryDate, no: { lt: no } },
      { entryDate, no, id: { lt: id } },
    ];
    return journalListRows(db, { ...where, OR: before }, options.take, options);
  }
  return journalListRows(db, where, options.take, options);
}

async function journalListRows(
  db: Db,
  where: Prisma.JournalEntryWhereInput,
  take: number,
  options: PayrollVisibility,
  skip?: number,
) {
  const rows = await db.journalEntry.findMany({
    where,
    orderBy: [...journalOrder],
    skip,
    take,
    include: listInclude,
  });
  const labels = await payrollRedactions(db, rows, options);
  const results = rows.map((row) =>
    toListRow({ ...row, description: labels.get(row.id) ?? row.description }),
  );
  const opening = rows.find((row) => row.kind === "opening");
  if (opening && (await isCarriedOpening(db, opening, fromDbDate(opening.entryDate)))) {
    for (const row of results)
      if (row.kind === "opening" && row.entryDate === fromDbDate(opening.entryDate))
        row.bulkBlockedReason = { label: "開始残高", message: CARRIED_OPENING_CORRECTION };
  }
  return results;
}

// ---------------------------------------------------------------------------
// Reads: the detail
// ---------------------------------------------------------------------------

export interface JournalEntryDetailLine {
  lineNo: number;
  side: Side;
  accountId: string;
  accountCode: string;
  accountName: string;
  accountKind: AccountKind;
  subAccountId: string | null;
  subAccountName: string | null;
  amount: Money;
  taxCategoryCode: string;
  taxCategoryName: string;
  taxAmount: Money;
  segmentId: string | null;
  segmentName: string | null;
  partnerId: string | null;
  partnerName: string | null;
  description: string | null;
  memoTags: { id: string; name: string }[];
}

export interface JournalEntryDetail {
  id: string;
  no: number;
  entryDate: CalendarDate;
  description: string;
  kind: EntryKind;
  sourceKind: SourceKind;
  sourceId: string | null;
  status: EntryStatus;
  voidReason: string | null;
  voidedAt: Date | null;
  createdBy: string;
  createdAt: Date;
  postedAt: Date;
  fiscalYear: {
    id: string;
    no: number;
    startDate: CalendarDate;
    endDate: CalendarDate;
    lockedThrough: CalendarDate | null;
    status: FiscalYearStatus;
    accountingMethod: AccountingMethod;
  };
  lines: JournalEntryDetailLine[];
  debitTotal: Money;
  creditTotal: Money;
  /** Set on a reversal: the entry it cancels. */
  reversalOf: EntryRef | null;
  /** Set on a voided entry: the reversal that cancels it. */
  reversal: EntryRef | null;
  /** Set on a corrected entry: its replacement. */
  replacedBy: EntryRef | null;
  /** The entries this one corrects. */
  replaces: EntryRef[];
  manualTrade: { id: string; direction: "receivable" | "payable" } | null;
  externalNumber: string | null;
  /** On or before the fiscal year's close (締め済み). */
  isLocked: boolean;
  firstOpenDate: CalendarDate | null;
  /** The date a void or a correction gives the reversal; `null` when it cannot be voided. */
  reversalDate: CalendarDate | null;
  /** Why it cannot be voided or corrected (owner-facing), `null` when it can. */
  blockedReason: string | null;
  withdrawalPayments?: WithdrawalPayment[];
}

const detailInclude = {
  externalDocumentNumber: { select: { number: true } },
  manualOpenTrade: { select: { id: true, direction: true } },
  manualTradeSettlement: { select: { trade: { select: { id: true, direction: true } } } },
  manualOpenTradeCancel: { select: { id: true, direction: true } },
  manualTradeReversal: { select: { trade: { select: { id: true, direction: true } } } },
  fiscalYear: true,
  lines: {
    orderBy: { lineNo: "asc" },
    include: {
      account: { select: { code: true, name: true, kind: true } },
      subAccount: { select: { name: true } },
      taxCategory: { select: { name: true } },
      segment: { select: { name: true } },
      partner: { select: { name: true } },
      memoTags: {
        include: { memoTag: { select: { id: true, name: true } } },
        orderBy: { memoTag: { name: "asc" } },
      },
    },
  },
  reversalOf: { select: entryRefSelect },
  reversal: { select: entryRefSelect },
  replacedBy: { select: entryRefSelect },
  replaces: { select: entryRefSelect, orderBy: { no: "asc" } },
} as const;

/** One entry with the names of its lines, its chain and its close state; `null` when not found. */
export async function getJournalEntryDetail(
  db: Db,
  entryId: string,
  options: PayrollVisibility = {},
): Promise<JournalEntryDetail | null> {
  const row = await db.journalEntry.findUnique({ where: { id: entryId }, include: detailInclude });
  if (!row) return null;
  const entryDate = fromDbDate(row.entryDate);
  const label = (await payrollRedactions(db, [row], options)).get(row.id);
  const period = toFiscalYearContext(row.fiscalYear);
  const plan = reversalPlan({ status: row.status, kind: row.kind, entryDate }, row.fiscalYear);
  // A grouped withdrawal can be voided together, but its entries cannot be corrected separately.
  const allocation =
    row.status === "posted" && row.sourceKind === "wallet_txn"
      ? await db.depositAllocation.findFirst({
          where: { journalEntryId: row.id, cancelledAt: null, statement: { amount: { lt: 0n } } },
        })
      : null;
  const payments = allocation
    ? (await withdrawalPayments(db, [allocation.statementId])).get(allocation.statementId)
    : undefined;
  const owned = await ownedEntryProblem(db, row, undefined);
  let debitTotal = 0n;
  let creditTotal = 0n;
  for (const line of row.lines) {
    if (line.side === "debit") debitTotal += line.amount;
    else creditTotal += line.amount;
  }
  return {
    id: row.id,
    no: row.no,
    entryDate,
    description: label ?? row.description,
    kind: row.kind,
    sourceKind: row.sourceKind,
    externalNumber: row.externalDocumentNumber?.number ?? null,
    sourceId: label ? null : row.sourceId,
    status: row.status,
    voidReason: label ? null : row.voidReason,
    voidedAt: row.voidedAt,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    postedAt: row.postedAt,
    fiscalYear: {
      id: row.fiscalYear.id,
      no: row.fiscalYear.no,
      startDate: period.startDate,
      endDate: period.endDate,
      lockedThrough: period.lockedThrough,
      status: period.status,
      accountingMethod: period.accountingMethod,
    },
    lines: row.lines.map((line) => ({
      lineNo: line.lineNo,
      side: line.side,
      accountId: line.accountId,
      accountCode: line.account.code,
      accountName: line.account.name,
      accountKind: line.account.kind,
      subAccountId: line.subAccountId,
      subAccountName: line.subAccount?.name ?? null,
      amount: line.amount,
      taxCategoryCode: line.taxCategoryCode,
      taxCategoryName: line.taxCategory.name,
      taxAmount: line.taxAmount,
      segmentId: line.segmentId,
      segmentName: line.segment?.name ?? null,
      partnerId: line.partnerId,
      partnerName: line.partner?.name ?? null,
      description: label ? null : line.description,
      memoTags: line.memoTags.map((tag) => tag.memoTag),
    })),
    debitTotal,
    creditTotal,
    reversalOf: row.reversalOf ? toEntryRef(row.reversalOf) : null,
    reversal: row.reversal ? toEntryRef(row.reversal) : null,
    replacedBy: row.replacedBy ? toEntryRef(row.replacedBy) : null,
    replaces: row.replaces.map(toEntryRef),
    manualTrade:
      row.manualOpenTrade ??
      row.manualTradeSettlement?.trade ??
      row.manualOpenTradeCancel ??
      row.manualTradeReversal?.trade ??
      null,
    isLocked: isLocked(entryDate, period),
    firstOpenDate: firstOpenDate(period),
    withdrawalPayments: payments,
    reversalDate: owned && !payments ? null : plan.date,
    blockedReason: plan.blocked?.message ?? owned,
  };
}

/** The entries whose history the detail shows: itself and the ones chained to it. */
export function chainedEntryIds(detail: JournalEntryDetail): string[] {
  return [
    detail.id,
    ...[detail.reversal, detail.replacedBy, detail.reversalOf].flatMap((ref) =>
      ref ? [ref.id] : [],
    ),
    ...detail.replaces.map((ref) => ref.id),
  ];
}

export interface EntryHistoryRow {
  id: string;
  at: Date;
  actor: string;
  action: string;
  entryId: string | null;
  /** The number of the entry the row is about. */
  entryNo: number | null;
  before: Prisma.JsonValue | null;
  after: Prisma.JsonValue | null;
  reason: string | null;
}

/** The audit log of the given entries (`entity = journal_entry`), oldest first (11 §5). Read only. */
export async function loadEntryHistory(
  db: Db,
  entryIds: readonly string[],
  options: PayrollVisibility = {},
): Promise<EntryHistoryRow[]> {
  const ids = [...new Set(entryIds)];
  if (ids.length === 0) return [];
  const rows = await db.auditLog.findMany({
    where: { entity: "journal_entry", entityId: { in: ids } },
    orderBy: [{ at: "asc" }, { id: "asc" }],
  });
  const entries = await db.journalEntry.findMany({
    where: { id: { in: ids } },
    select: { ...payrollEntrySelect, no: true },
  });
  const hidden = await payrollRedactions(db, entries, options);
  const numbers = new Map(entries.map((entry) => [entry.id, entry.no]));
  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    actor: row.actor,
    action: row.action,
    entryId: row.entityId,
    entryNo: row.entityId ? (numbers.get(row.entityId) ?? null) : null,
    before: hidden.has(row.entityId ?? "") ? null : row.before,
    after: hidden.has(row.entityId ?? "") ? null : row.after,
    reason: hidden.has(row.entityId ?? "") ? null : row.reason,
  }));
}

// ---------------------------------------------------------------------------
// Reads: the options of the forms
// ---------------------------------------------------------------------------

export interface EntryFormFiscalYear {
  bookOnlySmallEligible?: boolean;
  bookOnlyMissingBefore?: boolean;
  id: string;
  no: number;
  startDate: CalendarDate;
  endDate: CalendarDate;
  lockedThrough: CalendarDate | null;
  status: FiscalYearStatus;
  consumptionTax: ConsumptionTaxMethod;
  accountingMethod: AccountingMethod;
}

export interface EntryFormWallet {
  id: string;
  name: string;
  kind: WalletKind;
  accountId: string;
  accountCode: string;
  accountName: string;
  accountKind: AccountKind;
  subAccountId: string | null;
  subAccountName: string | null;
  defaultSegmentId: string | null;
  isActive: boolean;
}

export interface EntryFormAccount {
  id: string;
  code: string;
  name: string;
  kind: AccountKind;
  group: AccountGroup;
  defaultTaxCategoryCode: string | null;
  defaultSegmentId: string | null;
  isCashLike: boolean;
  isActive: boolean;
  /** Made from the current standard chart (its codes mean what the chart says). */
  standardChart?: boolean;
  /** Practical guidance for choosing this account; never an internal code. */
  note?: string | null;
}

export interface EntryFormOptions {
  fiscalYears: EntryFormFiscalYear[];
  wallets: EntryFormWallet[];
  accounts: EntryFormAccount[];
  subAccounts: { id: string; accountId: string; name: string; isActive: boolean }[];
  taxCategories: {
    code: string;
    name: string;
    kind: TaxKind;
    direction: TaxDirection;
    isActive: boolean;
  }[];
  showSegments: boolean;
  segments: { id: string; code: string; name: string; isActive: boolean }[];
  partners: {
    id: string;
    name: string;
    defaultAccountId: string | null;
    defaultSegmentId: string | null;
    defaultTaxCategoryCode: string | null;
    isActive: boolean;
  }[];
  memoTags: { id: string; name: string; isActive: boolean }[];
  /** Every rule (disabled ones too): the forms resolve the rate with `resolveTaxRule`. */
  taxRules: TaxRateRule[];
}

/** Fiscal-year choices and the book-only small purchase test shared by transaction forms. */
export async function loadEntryFormFiscalYears(db: Db): Promise<EntryFormFiscalYear[]> {
  const fiscalYears = await listFiscalYears(db);
  const assessments = fiscalYears.some((year) => year.consumptionTax !== "exempt")
    ? (await loadConsumptionTaxAssessments(db, fiscalYears, null)).years
    : {};
  return fiscalYears.map((year) => {
    const assessment = assessments[year.id];
    // 特定期間だけで少額特例の対象と決まれば、基準期間が分からなくても選べる (03 §2.3)。
    const smallEligible = Boolean(assessment && allowsSmallPurchaseException(assessment));
    return {
      id: year.id,
      no: year.no,
      startDate: year.startDate,
      endDate: year.endDate,
      lockedThrough: year.lockedThrough,
      status: year.status,
      consumptionTax: year.consumptionTax,
      accountingMethod: year.accountingMethod,
      bookOnlyMissingBefore: !!assessment?.missingBefore && !smallEligible,
      bookOnlySmallEligible: smallEligible,
    };
  });
}

/**
 * The choices of the transaction forms (11 §4): active rows, plus the rows named in `includeIds`
 * even when inactive (the lines of an entry being corrected keep their values; `isActive` tells).
 */
export async function loadEntryFormOptions(
  db: Db,
  options: { includeIds?: readonly string[] } = {},
): Promise<EntryFormOptions> {
  const include = [...new Set(options.includeIds ?? [])];
  const activeOr = { OR: [{ isActive: true }, { id: { in: include } }] };
  const fiscalYears = await loadEntryFormFiscalYears(db);
  const wallets = await db.wallet.findMany({
    where: activeOr,
    orderBy: { id: "asc" },
    include: {
      account: { select: { code: true, name: true, kind: true } },
      subAccount: { select: { name: true } },
    },
  });
  const accounts = await db.account.findMany({ where: activeOr, orderBy: { code: "asc" } });
  const subAccounts = await db.subAccount.findMany({
    where: activeOr,
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, accountId: true, name: true, isActive: true },
  });
  const taxCategories = await db.taxCategory.findMany({
    where: { OR: [{ isActive: true }, { code: { in: include } }] },
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
    select: { code: true, name: true, kind: true, direction: true, isActive: true },
  });
  const segments = await db.segment.findMany({
    where: activeOr,
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
    select: { id: true, code: true, name: true, isActive: true },
  });
  const partners = await db.partner.findMany({
    where: activeOr,
    orderBy: [{ nameKana: { sort: "asc", nulls: "last" } }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      defaultAccountId: true,
      defaultSegmentId: true,
      defaultTaxCategoryCode: true,
      isActive: true,
    },
  });
  const memoTags = await db.memoTag.findMany({
    where: activeOr,
    orderBy: { name: "asc" },
    select: { id: true, name: true, isActive: true },
  });
  return {
    fiscalYears,
    wallets: wallets.map((wallet) => ({
      id: wallet.id,
      name: wallet.name,
      kind: wallet.kind,
      accountId: wallet.accountId,
      accountCode: wallet.account.code,
      accountName: wallet.account.name,
      accountKind: wallet.account.kind,
      subAccountId: wallet.subAccountId,
      subAccountName: wallet.subAccount?.name ?? null,
      defaultSegmentId: wallet.defaultSegmentId,
      isActive: wallet.isActive,
    })),
    accounts: accounts.map((account) => ({
      id: account.id,
      code: account.code,
      name: account.name,
      kind: account.kind,
      group: account.group,
      defaultTaxCategoryCode: account.defaultTaxCategoryCode,
      defaultSegmentId: account.defaultSegmentId,
      isCashLike: account.isCashLike,
      isActive: account.isActive,
      standardChart: account.standardChart,
      note: account.note,
    })),
    subAccounts,
    taxCategories,
    showSegments: usesSegments(segments),
    segments,
    partners,
    memoTags,
    taxRules: await loadTaxRules(db),
  };
}

// ---------------------------------------------------------------------------
// Reads: the recent choices of the forms
// ---------------------------------------------------------------------------

/** How many recent accounts and partners the forms offer first (11 §4). */
const RECENT_CHOICES = 5;
/** The newest journal lines read for them (a one-person company's few years). */
const CANDIDATE_LINES = 2_000;

/** What the last 収入 or 支出 with a partner took (11 §4.7). */
export interface EntryPreset {
  accountId: string;
  /** The date of that entry: the tax category is read on the new one's date (02 §3). */
  entryDate: CalendarDate;
  taxCategoryCode: string;
  segmentId: string | null;
}

export interface EntryCandidates {
  /** Account ids, most recently used first, at most `RECENT_CHOICES` each. */
  recentAccounts: { income: string[]; expense: string[]; voucher: string[] };
  recentPartnerIds: string[];
  /** By partner id: the 科目・税区分・セグメント of its newest 収入 / 支出 line. */
  partnerPresets: Record<string, { income?: EntryPreset; expense?: EntryPreset }>;
}

type FlowType = "income" | "expense";

/**
 * Whether a line is the 科目 of a 収入 or a 支出 (11 §4.1, §4.2), active or not: a revenue line on the
 * credit side, or a line on the debit side of an account the 支出 form takes. In an entry with
 * revenue only the expense lines count on the debit side: its assets and liabilities are the other
 * side of the sale (the receivable), not something a 支出 chose. The other lines are the money side
 * or the other direction.
 */
function flowOf(
  line: {
    side: Side;
    account: { id: string; code: string; kind: AccountKind; isCashLike: boolean };
  },
  withRevenue: boolean,
  walletAccountIds: ReadonlySet<string>,
): FlowType | null {
  const { id, code, kind, isCashLike } = line.account;
  const account = { id, code, kind, isCashLike };
  if (line.side === "credit") {
    return allowedSimpleEntryAccount(account, "income", walletAccountIds) ? "income" : null;
  }
  return (!withRevenue || kind === "expense") &&
    allowedSimpleEntryAccount(account, "expense", walletAccountIds)
    ? "expense"
    : null;
}

/**
 * 最近の候補と取引先の前回の値 (11 §4.7). Reads the entries in force (no reversals, no voided
 * entries; no 開始仕訳 and 決算振替 either: they carry balances, nobody chose those accounts), newest
 * first by date and then by number. 収入 and 支出 look only at the lines a 収入 / 支出 would make its
 * 科目 (`flowOf`), so a partner's preset never comes from the other direction; 伝票 at every account
 * not tied to a wallet. Inactive accounts and partners are not offered; a preset keeps the last
 * values as they were (the form skips the ones it no longer offers). `lineLimit` is for the tests.
 */
export async function loadEntryCandidates(
  db: Db,
  options: { lineLimit?: number } = {},
): Promise<EntryCandidates> {
  const lineLimit = options.lineLimit ?? CANDIDATE_LINES;
  const walletAccountIds = walletAccountIdsOf(
    await db.wallet.findMany({ select: { accountId: true, isActive: true } }),
  );
  const fetched = await db.journalLine.findMany({
    where: {
      journalEntry: { status: "posted", kind: { notIn: ["reversal", "opening", "closing"] } },
    },
    orderBy: [
      { journalEntry: { entryDate: "desc" } },
      { journalEntry: { no: "desc" } },
      { lineNo: "asc" },
    ],
    take: lineLimit,
    select: {
      journalEntryId: true,
      journalEntry: { select: { entryDate: true } },
      side: true,
      taxCategoryCode: true,
      segmentId: true,
      partnerId: true,
      account: { select: { id: true, code: true, kind: true, isCashLike: true, isActive: true } },
      partner: { select: { isActive: true } },
    },
  });
  // A full window may end inside its oldest entry: leave that entry out rather than read a part of
  // it (its receivable without the revenue would pass for a 支出).
  const cut = fetched.length === lineLimit ? fetched.at(-1)?.journalEntryId : undefined;
  const lines = cut ? fetched.filter((line) => line.journalEntryId !== cut) : fetched;
  const revenueEntries = new Set(
    lines.filter((line) => line.account.kind === "revenue").map((line) => line.journalEntryId),
  );

  const recent = {
    income: new Set<string>(),
    expense: new Set<string>(),
    voucher: new Set<string>(),
  };
  const partners = new Set<string>();
  const presets: EntryCandidates["partnerPresets"] = {};
  const remember = (set: Set<string>, id: string) => {
    if (set.size < RECENT_CHOICES) set.add(id);
  };
  for (const line of lines) {
    const { account } = line;
    if (account.isActive && !walletAccountIds.has(account.id)) remember(recent.voucher, account.id);
    const flow = flowOf(line, revenueEntries.has(line.journalEntryId), walletAccountIds);
    if (flow && account.isActive) remember(recent[flow], account.id);
    if (!line.partnerId || !line.partner?.isActive) continue;
    remember(partners, line.partnerId);
    if (!flow) continue;
    const preset = (presets[line.partnerId] ??= {});
    preset[flow] ??= {
      accountId: account.id,
      entryDate: fromDbDate(line.journalEntry.entryDate),
      taxCategoryCode: line.taxCategoryCode,
      segmentId: line.segmentId,
    };
  }
  return {
    recentAccounts: {
      income: [...recent.income],
      expense: [...recent.expense],
      voucher: [...recent.voucher],
    },
    recentPartnerIds: [...partners],
    partnerPresets: presets,
  };
}
