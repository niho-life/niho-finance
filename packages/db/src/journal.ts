import {
  allowsSmallPurchaseException,
  assertValidEntry,
  bookOnlyPurchase,
  bookOnlyPurchaseProblem,
  buildReversal,
  isMonthlyInventorySource,
  DEPRECIATION_EXPENSE_CODE,
  displayDate,
  getTaxCategory,
  isFoundingYear,
  resolveTaxRule,
  type LedgerError,
  LedgerValidationError,
  type CalendarDate,
  type JournalEntryInput,
  type JournalLineInput,
  type RecordedJournalEntry,
  type ValidationContext,
} from "@niho-finance/ledger";
import type { FiscalYear, Prisma, PrismaClient } from "./prisma";
import { appendAuditLog, auditLogData, type AuditEntry } from "./audit";
import { loadConsumptionTaxAssessments } from "./consumption-tax-assessment";
import { fromDbDate, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { toFiscalYearContext } from "./fiscal-year-read";
import { listFiscalYears, requireCompanyRow } from "./settings-read";
import { loadTaxRules } from "./tax-rules";

type Tx = Prisma.TransactionClient;

/** Room for 20+ concurrent postings that queue on the fiscal year lock. */
const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

export interface PostJournalEntryInput extends JournalEntryInput {
  /** Defaults to the fiscal year that contains `entryDate`. */
  fiscalYearId?: string;
}

export interface ActorOptions {
  /** Recorded as `created_by` and in the audit log. */
  actor: string;
}

/** Set only by 開始残高 (opening-balance.ts), which keeps one balanced, open, balance-sheet entry. */
export interface CarriedOpeningOptions {
  carriedOpening?: true;
}

export interface VoidJournalEntryOptions extends ActorOptions, CarriedOpeningOptions {
  reason: string;
  monthlyAdjustment?: true;
  /** Date of the reversal. Defaults to the original date; pass the first open date when its month is closed. */
  date?: CalendarDate;
}

export interface StoredJournalLine extends JournalLineInput {
  id: string;
  lineNo: number;
  subAccountId: string | null;
  segmentId: string | null;
  partnerId: string | null;
  description: string | null;
  memoTagIds: string[];
}

export interface StoredJournalEntry extends RecordedJournalEntry {
  fiscalYearId: string;
  sourceId: string | null;
  reversalOfId: string | null;
  replacedById: string | null;
  voidReason: string | null;
  voidedAt: Date | null;
  createdBy: string;
  createdAt: Date;
  postedAt: Date;
  lines: StoredJournalLine[];
}

export interface VoidJournalEntryResult {
  /** The original entry, now `voided`. */
  voided: StoredJournalEntry;
  /** The reversing entry that cancels it. */
  reversal: StoredJournalEntry;
}

export class JournalEntryNotFoundError extends Error {
  readonly entryId: string;

  constructor(entryId: string) {
    super(`journal entry ${entryId} was not found`);
    this.name = "JournalEntryNotFoundError";
    this.entryId = entryId;
  }
}

export const CARRIED_OPENING_CORRECTION =
  "引き継いだ開始残高の仕訳です。設定 › 会計期間 の開始残高で直してください";

/** The first fiscal year of a book that was started after the company's founding year. */
export async function carriedOpeningYear(tx: Tx) {
  const first = await tx.fiscalYear.findFirst({ orderBy: { no: "asc" } });
  if (!first) return null;
  const year = { id: first.id, no: first.no, startDate: fromDbDate(first.startDate) };
  return isFoundingYear(year, fromDbDate((await requireCompanyRow(tx)).foundedOn)) ? null : year;
}

/** The carried opening balance of that year, or the entry that reversed one on the same day. */
export async function isCarriedOpening(
  tx: Tx,
  entry: Pick<StoredJournalEntry, "kind" | "fiscalYearId" | "reversalOfId">,
  date: CalendarDate,
): Promise<boolean> {
  if (entry.kind !== "opening" && entry.kind !== "reversal") return false;
  const year = await carriedOpeningYear(tx);
  if (!year || year.id !== entry.fiscalYearId || year.startDate !== date) return false;
  if (entry.kind === "opening") return true;
  if (!entry.reversalOfId) return false;
  const original = await tx.journalEntry.findUnique({
    where: { id: entry.reversalOfId },
    select: { kind: true, entryDate: true },
  });
  return original?.kind === "opening" && fromDbDate(original.entryDate) === date;
}

/**
 * Posts an entry atomically: lock the fiscal year → validate with the ledger rules →
 * take the next number → insert the entry and its lines → append the audit log.
 */
export async function postJournalEntry(
  prisma: PrismaClient,
  input: PostJournalEntryInput,
  options: ActorOptions,
): Promise<StoredJournalEntry> {
  return prisma.$transaction(
    (tx) => postJournalEntryInTransaction(tx, input, options),
    TRANSACTION_OPTIONS,
  );
}

/** `postJournalEntry` inside a transaction the caller already holds (e.g. the seed). */
export async function postJournalEntryInTransaction(
  tx: Tx,
  input: PostJournalEntryInput,
  options: ActorOptions & CarriedOpeningOptions,
): Promise<StoredJournalEntry> {
  const fiscalYear = await lockFiscalYear(tx, {
    fiscalYearId: input.fiscalYearId,
    date: input.entryDate,
  });
  if (input.kind === "opening" && !options.carriedOpening && (await carriedOpeningYear(tx)))
    throw new SettingsError(CARRIED_OPENING_CORRECTION);
  const entry = await insertEntry(tx, fiscalYear, input, options.actor);
  await appendAuditLog(tx, {
    actor: options.actor,
    action: "journal_entry.post",
    entity: "journal_entry",
    entityId: entry.id,
    after: entry,
  });
  return entry;
}

/**
 * Voids an entry: registers the reversing entry (debit and credit swapped, `kind = reversal`)
 * and marks the original `voided`. Nothing is rewritten; both entries stay in the ledger.
 */
export async function voidJournalEntry(
  prisma: PrismaClient,
  entryId: string,
  options: VoidJournalEntryOptions,
): Promise<VoidJournalEntryResult> {
  return prisma.$transaction(
    (tx) => voidJournalEntryInTransaction(tx, entryId, options),
    TRANSACTION_OPTIONS,
  );
}

export async function isMonthlyDepreciationEntry(
  db: Tx,
  entry: Pick<StoredJournalEntry, "id" | "sourceKind" | "kind">,
) {
  return (
    entry.sourceKind === "fixed_asset" &&
    entry.kind === "normal" &&
    (await db.journalLine.count({
      where: { journalEntryId: entry.id, account: { code: DEPRECIATION_EXPENSE_CODE } },
    })) > 0
  );
}

/** `voidJournalEntry` inside a transaction the caller already holds. */
export async function voidJournalEntryInTransaction(
  tx: Tx,
  entryId: string,
  options: VoidJournalEntryOptions,
): Promise<VoidJournalEntryResult> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "journal_entry" WHERE "id" = ${entryId} FOR UPDATE`;
  if (locked.length === 0) throw new JournalEntryNotFoundError(entryId);

  const receipt = await tx.receipt.findFirst({
    where: {
      voidedAt: null,
      OR: [
        { journalEntryId: entryId },
        {
          journalEntry: {
            manualTradeSettlement: {
              trade: { settlements: { some: { journalEntryId: entryId, reversalEntryId: null } } },
            },
          },
        },
        {
          journalEntry: {
            manualOpenTrade: {
              settlements: { some: { journalEntryId: entryId, reversalEntryId: null } },
            },
          },
        },
      ],
    },
    select: { number: true },
  });
  if (receipt) {
    throw new SettingsError(`先に領収書 ${receipt.number} を無効にしてください`);
  }

  const original = await loadStoredEntry(tx, entryId);
  const schedules = await tx.expenseSchedule.findMany({
    where: { paymentLine: { journalEntryId: entryId } },
  });

  if (schedules.length && options.date && options.date !== original.entryDate)
    throw new SettingsError("締めた月の前払費用は取り消せません");
  if (
    !options.monthlyAdjustment &&
    (await tx.expenseSchedulePosting.count({ where: { journalEntryId: entryId } }))
  )
    throw new SettingsError("前払費用の登録から取り消してください");
  if (
    !options.monthlyAdjustment &&
    original.kind === "normal" &&
    (isMonthlyInventorySource(original.sourceId) ||
      (await isMonthlyDepreciationEntry(tx, original)))
  ) {
    throw new SettingsError("月次確認で取り消してください");
  }
  if (!options.carriedOpening && (await isCarriedOpening(tx, original, original.entryDate)))
    throw new SettingsError(CARRIED_OPENING_CORRECTION);
  const reason = options.reason.trim();
  const reversalInput = buildReversal(original, {
    date: options.date ?? original.entryDate,
    reason,
  });
  const fiscalYear = await lockFiscalYear(tx, { date: reversalInput.entryDate });
  if (original.sourceKind === "fixed_asset" && original.kind === "adjusting" && original.sourceId) {
    await tx.$queryRaw`SELECT id FROM fixed_asset WHERE id = ${original.sourceId} FOR UPDATE`;
    const asset = await tx.fixedAsset.findFirst({
      where: {
        id: original.sourceId,
        disposedAt: { gt: fiscalYear.endDate },
        OR: [{ disposalEntryId: null }, { disposalEntry: { status: "posted" } }],
      },
      select: { name: true },
    });
    if (asset) throw new SettingsError(`${asset.name} の除却・売却を先に取り消してください`);
  }
  if (schedules.length) {
    await tx.$queryRaw`SELECT id FROM expense_schedule WHERE payment_line_id IN (SELECT id FROM journal_line WHERE journal_entry_id = ${entryId}) ORDER BY id FOR UPDATE`;
    if (
      await tx.expenseSchedulePosting.count({
        where: {
          scheduleId: { in: schedules.map((row) => row.id) },
          journalEntry: { status: "posted" },
        },
      })
    )
      throw new SettingsError("前払費用の計上を先に取り消してください");
  }
  const reversal = await insertEntry(tx, fiscalYear, reversalInput, options.actor);

  await tx.journalEntry.update({
    where: { id: entryId },
    data: { status: "voided", voidedAt: new Date(), voidReason: reason },
  });
  await tx.externalDocumentNumber.updateMany({
    where: { entryId, voidedAt: null },
    data: { voidedAt: new Date() },
  });
  for (const schedule of schedules) {
    const after = await tx.expenseSchedule.update({
      where: { id: schedule.id },
      data: { status: "cancelled" },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "expense_schedule.void",
      entity: "expense_schedule",
      entityId: schedule.id,
      before: { status: schedule.status },
      after: { status: after.status },
      reason,
    });
  }
  const voided = await loadStoredEntry(tx, entryId);

  await appendAuditLog(tx, {
    actor: options.actor,
    action: "journal_entry.post",
    entity: "journal_entry",
    entityId: reversal.id,
    after: reversal,
    reason,
  });
  await appendAuditLog(tx, {
    actor: options.actor,
    action: "journal_entry.void",
    entity: "journal_entry",
    entityId: entryId,
    before: headerOf(original),
    after: headerOf(voided),
    reason,
  });
  return { voided, reversal };
}

/** Loads one entry with its lines in line order. */
export async function loadStoredEntry(
  db: Tx | PrismaClient,
  entryId: string,
): Promise<StoredJournalEntry> {
  const row = await db.journalEntry.findUnique({ where: { id: entryId }, include: storedInclude });
  if (!row) throw new JournalEntryNotFoundError(entryId);
  return toStoredEntry(row);
}

const storedInclude = {
  lines: { orderBy: { lineNo: "asc" }, include: { memoTags: { select: { memoTagId: true } } } },
} as const;

export function toStoredEntry(
  row: Prisma.JournalEntryGetPayload<{ include: typeof storedInclude }>,
): StoredJournalEntry {
  return {
    id: row.id,
    fiscalYearId: row.fiscalYearId,
    no: row.no,
    entryDate: fromDbDate(row.entryDate),
    description: row.description,
    kind: row.kind,
    sourceKind: row.sourceKind,
    sourceId: row.sourceId,
    status: row.status,
    reversalOfId: row.reversalOfId,
    replacedById: row.replacedById,
    voidReason: row.voidReason,
    voidedAt: row.voidedAt,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    postedAt: row.postedAt,
    lines: row.lines.map((line) => ({
      id: line.id,
      lineNo: line.lineNo,
      side: line.side,
      accountId: line.accountId,
      subAccountId: line.subAccountId,
      amount: line.amount,
      taxCategoryCode: line.taxCategoryCode,
      taxAmount: line.taxAmount,
      segmentId: line.segmentId,
      partnerId: line.partnerId,
      description: line.description,
      memoTagIds: line.memoTags.map((tag) => tag.memoTagId),
    })),
  };
}

function headerOf(entry: StoredJournalEntry): Omit<StoredJournalEntry, "lines"> {
  const { lines: _lines, ...header } = entry;
  return header;
}

function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

/**
 * Locks the fiscal year row until the transaction ends. Numbering and the close check
 * (`lockedThrough`, `status`) are then serialized per fiscal year.
 */
async function lockFiscalYear(
  tx: Tx,
  target: { fiscalYearId?: string | undefined; date: CalendarDate },
): Promise<FiscalYear> {
  let fiscalYearId = target.fiscalYearId;
  if (!fiscalYearId) {
    const day = toDbDate(target.date);
    const candidates = await tx.fiscalYear.findMany({
      where: { startDate: { lte: day }, endDate: { gte: day } },
      select: { id: true },
    });
    const [only, ...others] = candidates;
    if (!only || others.length > 0) {
      throw new LedgerValidationError([
        {
          code: "OUT_OF_FISCAL_YEAR",
          message: only
            ? `${displayDate(target.date)} を含む会計期間が複数あります`
            : `${displayDate(target.date)} を含む会計期間がありません。会計期間の中の日付にするか、設定 › 会計期間 で期を作ってください`,
        },
      ]);
    }
    fiscalYearId = only.id;
  }
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "fiscal_year" WHERE "id" = ${fiscalYearId} FOR UPDATE`;
  if (locked.length === 0) {
    throw new LedgerValidationError([
      { code: "OUT_OF_FISCAL_YEAR", message: "会計期間がありません" },
    ]);
  }
  return tx.fiscalYear.findUniqueOrThrow({ where: { id: fiscalYearId } });
}

export async function loadValidationContext(
  tx: Tx,
  fiscalYear: FiscalYear,
  inputs: readonly JournalEntryInput[],
): Promise<ValidationContext> {
  const lines = inputs.flatMap((input) => input.lines);
  const accountIds = unique(lines.map((line) => line.accountId));
  const subAccountIds = unique(
    lines.flatMap((line) => (line.subAccountId ? [line.subAccountId] : [])),
  );
  const accounts = await tx.account.findMany({
    where: { id: { in: accountIds } },
    select: { id: true, code: true, kind: true, isActive: true },
  });
  const subAccounts = await tx.subAccount.findMany({
    where: { id: { in: subAccountIds } },
    select: { id: true, accountId: true },
  });
  const taxCategories = await tx.taxCategory.findMany({
    where: { isActive: true },
    select: { code: true },
  });
  return {
    fiscalYear: toFiscalYearContext(fiscalYear),
    accounts: new Map(accounts.map((account) => [account.id, account])),
    subAccounts: new Map(subAccounts.map((subAccount) => [subAccount.id, subAccount])),
    taxCategoryCodes: new Set(taxCategories.map((category) => category.code)),
  };
}

/** Takes the next number of the fiscal year. Rolled back with the transaction, so no gaps. */
async function allocateEntryNo(tx: Tx, fiscalYearId: string, count: number): Promise<number> {
  const [row] = await tx.$queryRaw<{ no: number }[]>`
    UPDATE "fiscal_year"
       SET "next_entry_no" = "next_entry_no" + ${count}::int, "updated_at" = now()
     WHERE "id" = ${fiscalYearId}
    RETURNING "next_entry_no" - ${count}::int AS "no"`;
  if (!row) throw new Error(`fiscal year ${fiscalYearId} disappeared while numbering`);
  return row.no;
}

export async function loadBookOnlyContext(
  tx: Tx,
  year: FiscalYear,
  inputs: readonly JournalEntryInput[],
) {
  const exceptions = inputs.flatMap((input) =>
    input.kind === "reversal"
      ? []
      : input.lines.flatMap((line) => bookOnlyPurchase(line.taxCategoryCode) ?? []),
  );
  const taxable = year.consumptionTax !== "exempt";
  const needsAssessment = taxable && exceptions.some((category) => category.reason.key === "small");
  const assessment = needsAssessment
    ? (await loadConsumptionTaxAssessments(tx, await listFiscalYears(tx), null)).years[year.id]
    : undefined;
  return {
    taxable,
    smallEligible: assessment !== undefined && allowsSmallPurchaseException(assessment),
    missingBefore: !!assessment?.missingBefore,
    taxRules:
      exceptions.length && year.accountingMethod === "tax_exclusive" ? await loadTaxRules(tx) : [],
  };
}

export function assertBookOnlyPurchases(
  year: FiscalYear,
  input: JournalEntryInput,
  context: Awaited<ReturnType<typeof loadBookOnlyContext>>,
) {
  if (input.kind === "reversal") return;
  const exceptions = input.lines.flatMap((line, lineIndex) => {
    const category = bookOnlyPurchase(line.taxCategoryCode);
    return category ? [{ line, lineIndex, category }] : [];
  });
  if (!exceptions.length) return;
  const { taxable, smallEligible, missingBefore, taxRules } = context;
  const grossByPurchase = new Map<string, bigint>();
  const purchaseKey = (line: JournalLineInput) =>
    JSON.stringify([line.side, line.partnerId ?? null]);
  for (const line of input.lines) {
    if (getTaxCategory(line.taxCategoryCode)?.direction !== "purchase") continue;
    const key = purchaseKey(line);
    const rule =
      year.accountingMethod === "tax_exclusive" && line.taxAmount !== 0n
        ? resolveTaxRule(line.taxCategoryCode, input.entryDate, taxRules)
        : undefined;
    if (year.accountingMethod === "tax_exclusive" && line.taxAmount !== 0n && !rule)
      throw new SettingsError("取引日の仕入税率が設定されていません");
    const taxShare =
      year.accountingMethod === "tax_exclusive"
        ? (line.taxAmount * BigInt(rule?.deductiblePercent ?? 100)) / 100n
        : 0n;
    const gross = line.amount + taxShare;
    grossByPurchase.set(key, (grossByPurchase.get(key) ?? 0n) + gross);
  }
  const errors: LedgerError[] = [];
  for (const { line, lineIndex } of exceptions) {
    const message = bookOnlyPurchaseProblem(line.taxCategoryCode, {
      date: input.entryDate,
      gross: grossByPurchase.get(purchaseKey(line)) ?? line.amount,
      taxable,
      smallEligible,
      missingBefore,
    });
    if (message) errors.push({ code: "BOOK_ONLY_PURCHASE_INELIGIBLE", message, lineIndex });
  }
  if (errors.length) throw new LedgerValidationError(errors);
}

async function insertEntry(
  tx: Tx,
  fiscalYear: FiscalYear,
  input: JournalEntryInput,
  actor: string,
): Promise<StoredJournalEntry> {
  const [entry] = await insertEntries(tx, fiscalYear, [input], actor);
  return entry!;
}

export async function insertChunks<T>(rows: readonly T[], insert: (data: T[]) => Promise<unknown>) {
  for (let start = 0; start < rows.length; start += 500) {
    await insert(rows.slice(start, start + 500));
  }
}

async function insertEntries(
  tx: Tx,
  fiscalYear: FiscalYear,
  inputs: readonly JournalEntryInput[],
  actor: string,
) {
  if (!inputs.length) return [];
  const context = await loadValidationContext(tx, fiscalYear, inputs);
  const bookOnly = await loadBookOnlyContext(tx, fiscalYear, inputs);
  for (const input of inputs) {
    assertValidEntry(input, context);
    assertBookOnlyPurchases(fiscalYear, input, bookOnly);
  }
  const first = await allocateEntryNo(tx, fiscalYear.id, inputs.length);
  const headers = inputs.map((input, index) => ({
    id: newId(),
    fiscalYearId: fiscalYear.id,
    no: first + index,
    entryDate: toDbDate(input.entryDate),
    description: input.description,
    kind: input.kind,
    sourceKind: input.sourceKind,
    sourceId: input.sourceId ?? null,
    reversalOfId: input.reversalOfId ?? null,
    createdBy: actor,
  }));
  const tags: Prisma.JournalLineMemoTagCreateManyInput[] = [];
  await insertChunks(headers, async (data) => {
    await tx.journalEntry.createMany({ data });
    const lines = data.flatMap((header) =>
      inputs[header.no - first]!.lines.map((line, index) => {
        const id = newId();
        for (const memoTagId of unique(line.memoTagIds ?? []))
          tags.push({ journalLineId: id, memoTagId });
        return {
          id,
          journalEntryId: header.id,
          lineNo: index + 1,
          side: line.side,
          accountId: line.accountId,
          subAccountId: line.subAccountId ?? null,
          amount: line.amount,
          taxCategoryCode: line.taxCategoryCode,
          taxAmount: line.taxAmount,
          segmentId: line.segmentId ?? null,
          partnerId: line.partnerId ?? null,
          description: line.description ?? null,
        };
      }),
    );
    await insertChunks(lines, (data) => tx.journalLine.createMany({ data }));
  });
  await insertChunks(tags, (data) => tx.journalLineMemoTag.createMany({ data }));
  const rows = await tx.journalEntry.findMany({
    where: { fiscalYearId: fiscalYear.id, no: { gte: first, lt: first + inputs.length } },
    orderBy: { no: "asc" },
    include: storedInclude,
  });
  return rows.map(toStoredEntry);
}

export async function postJournalEntriesInTransaction(
  tx: Tx,
  fiscalYear: FiscalYear,
  inputs: readonly JournalEntryInput[],
  actor: string,
  reason?: string,
) {
  const entries = await insertEntries(tx, fiscalYear, inputs, actor);
  await appendEntryLogs(
    tx,
    entries.map((entry) => ({
      actor,
      action: "journal_entry.post",
      entity: "journal_entry",
      entityId: entry.id,
      after: entry,
      reason,
    })),
  );
  return entries;
}

async function appendEntryLogs(tx: Tx, logs: AuditEntry[]) {
  await insertChunks(logs, (data) => tx.auditLog.createMany({ data: data.map(auditLogData) }));
}

export async function voidJournalEntriesInTransaction(
  tx: Tx,
  year: FiscalYear,
  originals: StoredJournalEntry[],
  { actor, reason }: VoidJournalEntryOptions,
) {
  const inputs = originals.map((original) =>
    buildReversal(original, { date: original.entryDate, reason }),
  );
  const reversals = await postJournalEntriesInTransaction(tx, year, inputs, actor, reason);
  const voidedAt = new Date();
  const change = { status: "voided" as const, voidedAt, voidReason: reason };
  await tx.journalEntry.updateMany({
    where: { id: { in: originals.map((entry) => entry.id) } },
    data: change,
  });
  await appendEntryLogs(
    tx,
    originals.map((original) => ({
      actor,
      action: "journal_entry.void",
      entity: "journal_entry",
      entityId: original.id,
      before: headerOf(original),
      after: { ...headerOf(original), ...change },
      reason,
    })),
  );
  return reversals;
}
