/**
 * Statement imports (12-imports §3, §6.3): the importable wallets and their format, the CSV preview
 * and import, and the two pieces every source shares — `insertWalletTransactions` (duplicates by
 * `(walletId, externalId)`) and `finishImportBatch` (the hook after an import). Imports never post
 * journal entries: lines arrive as `pending` for S5. Every write runs in one transaction and
 * appends to the audit log; neither `fileBytes` nor a line's `raw` goes into a snapshot.
 */
import {
  CSV_FORMAT_KEYS,
  CSV_FORMAT_LABELS,
  CSV_FORMATS,
  readStatementTable,
  zenginAccountTables,
  statementSource,
  detectCsvFormat,
  directionValuesOf,
  findUnmappedDirection,
  guessGenericColumns,
  guessGenericConfig,
  knownDirectionValues,
  matchExistingLines,
  rowNumberOf,
  parseStatement,
  sha256Hex,
  type CsvEncoding,
  type CsvFormatKey,
  type GenericCsvConfig,
  type ImportSource,
  type ParsedStatement,
  type RowFailure,
  type WalletTransactionDraft,
} from "@niho-finance/importers";
import {
  displayDate,
  formatYen,
  WALLET_KIND_LABELS,
  type CalendarDate,
  type Money,
  type WalletKind,
  type WalletTransactionStatus,
} from "@niho-finance/ledger";
import { z } from "zod";
import { Prisma, type Wallet } from "./prisma";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import { isUniqueViolation, SettingsError } from "./errors";
import { newId } from "./ids";
import {
  csvImportInputSchema,
  genericCsvConfigSchema,
  walletImporterInputSchema,
  type CsvImportInput,
  type ParsedCsvImportInput,
  type WalletImporterInput,
} from "./schemas/imports";
import type { WriteOptions } from "./settings";
import { runInTransaction, type Tx } from "./transaction";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ImportBatchSummary {
  cancelledAt: Date | null;
  id: string;
  walletId: string;
  walletName: string;
  source: ImportSource;
  /** Format key (CSV) or `stripe`. */
  importer: string | null;
  /** Name of the imported file (CSV). */
  originalName: string | null;
  periodFrom: CalendarDate | null;
  periodTo: CalendarDate | null;
  rowCount: number;
  importedCount: number;
  duplicateCount: number;
  failedCount: number;
  /** Why a sync failed; `null` when the import completed. */
  error: string | null;
  executedAt: Date;
  executedBy: string;
}

export interface ImportBatchDetail extends ImportBatchSummary {
  blockers: { status: WalletTransactionStatus; count: number }[];
  failures: RowFailure[];
  warnings: string[];
}

export interface ImportableWallet {
  id: string;
  name: string;
  kind: WalletKind;
  /** Saved format key (`null` = 自動判別), or `stripe`. */
  importer: string | null;
  /** Saved column mapping of the generic format. */
  importerConfig: GenericCsvConfig | null;
  /** Stripe wallets only. */
  stripe: { connected: boolean; lastSyncedAt: Date | null } | null;
  lastBatch: ImportBatchSummary | null;
  nihoApp?: { lastSyncedAt: Date | null; method?: string };
}

/** A parsed line in the preview. Amounts stay `bigint`: the web layer turns them into text. */
export interface PreviewRow {
  externalId: string;
  txnDate: CalendarDate;
  valueDate: CalendarDate | null;
  amount: Money;
  descriptionRaw: string;
  counterpartyRaw: string | null;
  balanceAfter: Money | null;
  category: string | null;
  /** Already stored in the wallet: the import counts it as a duplicate and skips it. */
  duplicate: boolean;
}

export interface CsvImportPreview {
  walletId: string;
  fileName: string;
  fileSha256: string;
  byteSize: number;
  encoding: CsvEncoding;
  /** The format the rows were read with: chosen, saved on the wallet, or detected. */
  format: CsvFormatKey | null;
  detectedFormat: CsvFormatKey | null;
  /** The column mapping used for the generic format. */
  config: GenericCsvConfig | null;
  guessed: boolean;
  suggestedColumns: ReturnType<typeof guessGenericColumns>;
  unmappedDirection: ReturnType<typeof findUnmappedDirection>;
  directionError: string | null;
  directionValues: string[];
  summary: {
    firstRow: number;
    depositCount: number;
    withdrawalCount: number;
    deposit: Money;
    withdrawal: Money;
    ignoredCount: number;
  };
  /** The first rows of the file as cells (for the mapping editor). */
  table: string[][];
  columnCount: number;
  /** The first lines, oldest first. Empty until a format (and, for 汎用, a mapping) is known. */
  rows: PreviewRow[];
  rowCount: number;
  /** Lines whose external ID the wallet already has. */
  duplicateCount: number;
  carriedCount: number;
  carriedMessage: string | null;
  failures: RowFailure[];
  warnings: string[];
  period: { from: CalendarDate; to: CalendarDate } | null;
  openingBalance: Money | null;
  closingBalance: Money | null;
  /** The same file (SHA-256) was imported before: the import is refused. */
  alreadyImported: { batchId: string; executedAt: Date } | null;
}

export interface ImportOutcome {
  carriedCount?: number;
  carriedMessage?: string | null;
  /** `null` when nothing was recorded (a sync that fetched nothing). */
  batchId: string | null;
  walletId: string;
  source: ImportSource;
  rowCount: number;
  importedCount: number;
  duplicateCount: number;
  failedCount: number;
  warnings: string[];
  /** Why a sync failed (no key, a Stripe API error); `null` when it completed. */
  error: string | null;
}

/**
 * The hook after an import (取込後の処理の差し込み点): S5 passes its rule-based registration of the
 * new lines. It runs inside the import's transaction, so a failure rolls the whole import back.
 */
export type AfterImportHook = (
  tx: Tx,
  batch: { id: string; walletId: string; source: ImportSource; transactionIds: string[] },
  options: { actor: string },
) => Promise<void>;

export interface ImportOptions {
  /** Recorded in the audit log and as the batch's `executedBy`. */
  actor: string;
  now?: Date;
  /** The address of a mailed statement the person saw while importing it (`statementMailSender`). */
  statementSender?: string | null;
  afterImport?: AfterImportHook;
}

/** The batch `finishImportBatch` reports to the hook. */
export interface ImportBatchRef {
  id: string;
  walletId: string;
  source: ImportSource;
}

// ---------------------------------------------------------------------------
// Reading batches and wallets
// ---------------------------------------------------------------------------

/** Lines shown in the preview (12-imports §1.2). */
const PREVIEW_ROWS = 20;
const DEFAULT_BATCH_LIMIT = 20;
const MAX_BATCH_LIMIT = 200;

const IMPORTABLE_WALLET_KINDS = ["bank", "card", "stripe", "other"] as const;
export const CSV_WALLET_KINDS: readonly WalletKind[] = ["bank", "card", "other"];

const NO_WALLET = "口座が見つかりません。画面を読み込み直してください";
const NOT_CSV_WALLET = "この口座は取り込めません。銀行・カード・その他の口座を選んでください";
const INACTIVE_WALLET = "この口座は無効です。設定 › 口座 で有効にしてください";
const ALREADY_IMPORTED = "このファイルは取り込み済みです。取込の履歴を確かめてください";

/** The columns of a batch summary: never `fileBytes`. */
const batchSummarySelect = {
  cancelledAt: true,
  id: true,
  walletId: true,
  source: true,
  importer: true,
  originalName: true,
  periodFrom: true,
  periodTo: true,
  rowCount: true,
  importedCount: true,
  duplicateCount: true,
  failedCount: true,
  error: true,
  executedAt: true,
  executedBy: true,
  wallet: { select: { name: true } },
} as const satisfies Prisma.ImportBatchSelect;

type BatchSummaryRow = Prisma.ImportBatchGetPayload<{ select: typeof batchSummarySelect }>;

function toImportBatchSummary(row: BatchSummaryRow): ImportBatchSummary {
  return {
    id: row.id,
    walletId: row.walletId,
    walletName: row.wallet.name,
    source: row.source,
    importer: row.importer,
    originalName: row.originalName,
    periodFrom: fromDbDateOrNull(row.periodFrom),
    periodTo: fromDbDateOrNull(row.periodTo),
    rowCount: row.rowCount,
    importedCount: row.importedCount,
    duplicateCount: row.duplicateCount,
    failedCount: row.failedCount,
    error: row.error,
    cancelledAt: row.cancelledAt,
    executedAt: row.executedAt,
    executedBy: row.executedBy,
  };
}

/** The latest batch of a wallet (internal: `stripe-links.ts` shows it too). */
export async function latestImportBatch(
  db: Db,
  walletId: string,
): Promise<ImportBatchSummary | null> {
  const row = await db.importBatch.findFirst({
    where: { walletId, cancelledAt: null },
    orderBy: [{ executedAt: "desc" }, { id: "desc" }],
    select: batchSummarySelect,
  });
  return row ? toImportBatchSummary(row) : null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** `ImportBatch.failures` read back defensively: anything but a list of failures is empty. */
function readFailures(value: Prisma.JsonValue): RowFailure[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): RowFailure[] => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
    const { rowNumber, reason, raw } = item;
    if (typeof rowNumber !== "number" || typeof reason !== "string") return [];
    return [isStringArray(raw) ? { rowNumber, reason, raw } : { rowNumber, reason }];
  });
}

function readWarnings(value: Prisma.JsonValue): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

/** A saved column mapping, or `null` when there is none or it no longer validates. */
export function readGenericCsvConfig(value: Prisma.JsonValue): GenericCsvConfig | null {
  if (value === null) return null;
  const parsed = genericCsvConfigSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const importableWalletInclude = {
  stripeAccount: { select: { lastSyncedAt: true } },
  nihoAppLink: { select: { method: true, lastSyncedAt: true } },
} as const satisfies Prisma.WalletInclude;

type ImportableWalletRow = Prisma.WalletGetPayload<{ include: typeof importableWalletInclude }>;

function matchesNihoAppMethod(kind: WalletKind, method: string | undefined): boolean {
  return (
    (kind === "cash" && method === "cash") ||
    (kind === "other" &&
      (method === "paypay" || method === "spacemarket" || method === "instabase"))
  );
}

function toImportableWallet(
  row: ImportableWalletRow,
  lastBatch: ImportBatchSummary | null,
): ImportableWallet {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    importer: row.importer,
    importerConfig: readGenericCsvConfig(row.importerConfig),
    stripe:
      row.kind === "stripe"
        ? {
            connected: row.stripeAccount !== null,
            lastSyncedAt: row.stripeAccount?.lastSyncedAt ?? null,
          }
        : null,
    lastBatch,
    ...(row.nihoAppLink && matchesNihoAppMethod(row.kind, row.nihoAppLink.method)
      ? { nihoApp: { lastSyncedAt: row.nihoAppLink.lastSyncedAt, method: row.nihoAppLink.method } }
      : {}),
  };
}

async function loadImportableWallet(db: Db, walletId: string): Promise<ImportableWallet> {
  const row = await db.wallet.findUniqueOrThrow({
    where: { id: walletId },
    include: importableWalletInclude,
  });
  return toImportableWallet(row, await latestImportBatch(db, walletId));
}

/**
 * The wallets the import screen lists (12-imports §1.1): active bank, card, Stripe and other
 * wallets, with their format and latest batch. NIHO app setup also lists cash wallets.
 */
export async function listImportableWallets(
  db: Db,
  { includeCash = false }: { includeCash?: boolean } = {},
): Promise<ImportableWallet[]> {
  const kinds = includeCash
    ? [...IMPORTABLE_WALLET_KINDS, "cash" as const]
    : [...IMPORTABLE_WALLET_KINDS];
  const rows = await db.wallet.findMany({
    where: { isActive: true, kind: { in: kinds } },
    orderBy: { id: "asc" },
    include: importableWalletInclude,
  });
  const lastBatches = await Promise.all(rows.map((row) => latestImportBatch(db, row.id)));
  return rows.map((row, index) => toImportableWallet(row, lastBatches[index] ?? null));
}

/** The history, newest first (20 by default). */
export async function listImportBatches(
  db: Db,
  options: { walletId?: string; limit?: number } = {},
): Promise<ImportBatchSummary[]> {
  const { walletId, limit } = options;
  const take =
    limit !== undefined && Number.isSafeInteger(limit) && limit > 0
      ? Math.min(limit, MAX_BATCH_LIMIT)
      : DEFAULT_BATCH_LIMIT;
  const rows = await db.importBatch.findMany({
    where: walletId === undefined ? {} : { walletId },
    orderBy: [{ executedAt: "desc" }, { id: "desc" }],
    take,
    select: batchSummarySelect,
  });
  return rows.map(toImportBatchSummary);
}

/** One batch with its failed rows and warnings (取込の結果). */
export async function getImportBatch(db: Db, id: string): Promise<ImportBatchDetail | null> {
  const row = await db.importBatch.findUnique({
    where: { id },
    select: { ...batchSummarySelect, failures: true, warnings: true },
  });
  if (!row) return null;
  return {
    ...toImportBatchSummary(row),
    blockers: row.source === "csv" && !row.cancelledAt ? await cancellationBlockers(db, id) : [],
    failures: readFailures(row.failures),
    warnings: readWarnings(row.warnings),
  };
}

// ---------------------------------------------------------------------------
// Formats of CSV wallets
// ---------------------------------------------------------------------------

export function isCsvFormatKey(value: string | null): value is CsvFormatKey {
  return value !== null && (CSV_FORMAT_KEYS as readonly string[]).includes(value);
}

/** A bank / card / other wallet that is active; anything else cannot import a CSV. */
export async function loadCsvWallet(db: Db, walletId: string): Promise<Wallet> {
  const wallet = await db.wallet.findUnique({ where: { id: walletId } });
  if (!wallet) throw new SettingsError(NO_WALLET, { field: "walletId" });
  if (!CSV_WALLET_KINDS.includes(wallet.kind)) {
    throw new SettingsError(NOT_CSV_WALLET, { field: "walletId" });
  }
  if (!wallet.isActive) throw new SettingsError(INACTIVE_WALLET, { field: "walletId" });
  return wallet;
}

/** Refuses a format meant for other kinds of wallet (e.g. a card statement into a bank). */
function assertFormatFitsWallet(format: CsvFormatKey, kind: WalletKind, field: string): void {
  const walletKinds = CSV_FORMATS.find((item) => item.key === format)?.walletKinds ?? [];
  if (walletKinds.includes(kind)) return;
  const kinds = walletKinds.map((item) => WALLET_KIND_LABELS[item]).join("・");
  throw new SettingsError(
    `「${CSV_FORMAT_LABELS[format]}」は${kinds}の口座の形式です。口座か取込形式を選び直してください`,
    { field },
  );
}

/** JSON with object keys sorted: Postgres `jsonb` does not keep the key order. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) sorted[key] = record[key];
    return sorted;
  });
}

/**
 * Saves the wallet's format and mapping (`wallet.update_importer`) unless they are already the
 * same. The mapping is kept for the generic format only.
 */
async function saveWalletImporter(
  tx: Tx,
  wallet: Pick<Wallet, "id" | "importer" | "importerConfig">,
  importer: CsvFormatKey | null,
  importerConfig: GenericCsvConfig | null,
  options: WriteOptions,
): Promise<void> {
  const config = importer === "generic" ? importerConfig : null;
  if (
    wallet.importer === importer &&
    canonicalJson(wallet.importerConfig) === canonicalJson(config)
  ) {
    return;
  }
  const after = await tx.wallet.update({
    where: { id: wallet.id },
    data: { importer, importerConfig: config === null ? Prisma.DbNull : toAuditJson(config) },
    select: { importer: true, importerConfig: true },
  });
  await appendAuditLog(tx, {
    actor: options.actor,
    action: "wallet.update_importer",
    entity: "wallet",
    entityId: wallet.id,
    before: { importer: wallet.importer, importerConfig: wallet.importerConfig },
    after,
  });
}

/**
 * 取込の設定 of a bank / card / other wallet (12-imports §1.4): a format (`null` = 自動判別, which
 * clears the mapping too) or 汎用 with its column mapping.
 */
export async function updateWalletImporter(
  db: Db,
  input: WalletImporterInput,
  options: WriteOptions,
): Promise<ImportableWallet> {
  const data = walletImporterInputSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    // An import reads the format it decided on once more: it must not change in between.
    await lockCsvImport(tx);
    const wallet = await loadCsvWallet(tx, data.walletId);
    if (data.importer !== null) assertFormatFitsWallet(data.importer, wallet.kind, "importer");
    if (data.importer === "generic" && data.importerConfig === null) {
      throw new SettingsError("列の対応を指定してください", { field: "importerConfig" });
    }
    await saveWalletImporter(tx, wallet, data.importer, data.importerConfig, options);
    return loadImportableWallet(tx, wallet.id);
  });
}

// ---------------------------------------------------------------------------
// CSV preview and import
// ---------------------------------------------------------------------------

interface CsvReading {
  fileSha256: string;
  encoding: CsvEncoding;
  table: string[][];
  detectedFormat: CsvFormatKey | null;
  format: CsvFormatKey | null;
  config: GenericCsvConfig | null;
  guessed: boolean;
  suggestedColumns: ReturnType<typeof guessGenericColumns>;
  unmappedDirection: ReturnType<typeof findUnmappedDirection>;
  /** `null` until a format (and, for 汎用, a column mapping) is known. */
  statement: ParsedStatement | null;
}

function parseCsvInput(input: CsvImportInput) {
  if (typeof input.section === "number" && input.section < 0) {
    throw new SettingsError("ファイルにこの口座の明細がありません", { field: "section" });
  }
  return csvImportInputSchema.parse(input);
}

export function readCsvSections(bytes: Uint8Array, section?: number) {
  const { table, encoding } = readStatementTable(bytes);
  const tables = zenginAccountTables(table);
  const hash = sha256Hex(bytes);
  if (section !== undefined && !tables[section]) {
    throw new SettingsError("ファイルにこの口座の明細がありません", { field: "section" });
  }
  return tables.map((table, index) => ({
    table,
    encoding,
    section: index,
    sectionCount: tables.length,
    detectedFormat: detectCsvFormat(table),
    fileSha256: tables.length === 1 ? hash : sha256Hex(hash + "#" + index),
  }));
}

/**
 * Reads the file: the format is the one chosen, else the one saved on the wallet, else the
 * detected one; the generic format uses the chosen mapping, else the saved one.
 */
export function readCsvFile(
  wallet: Wallet,
  input: Pick<ParsedCsvImportInput, "bytes" | "section" | "format" | "config">,
  file = readCsvSections(input.bytes, input.section)[input.section]!,
  detectedStatement?: ParsedStatement | null,
): CsvReading {
  const { table, encoding, detectedFormat, fileSha256 } = file;
  const savedFormat = isCsvFormatKey(wallet.importer) ? wallet.importer : null;
  const selected = input.format ?? savedFormat ?? detectedFormat;
  const saved =
    selected === "generic" || selected === null
      ? (input.config ?? readGenericCsvConfig(wallet.importerConfig))
      : null;
  const suggestedColumns =
    selected === null || (selected === "generic" && !saved) ? guessGenericColumns(table) : null;
  const config = saved ?? guessGenericConfig(table, suggestedColumns);
  const format = selected ?? (config ? "generic" : null);
  if (config?.columns.direction !== undefined && !config.directionValues) {
    const words = directionValuesOf(table, config);
    const values = knownDirectionValues(words);
    if (values) config.directionValues = values;
  }
  if (format !== null) assertFormatFitsWallet(format, wallet.kind, "format");
  const unmappedDirection = config ? findUnmappedDirection(table, config) : null;
  let statement =
    format === null || (format === "generic" && config === null)
      ? null
      : detectedStatement?.format === format
        ? detectedStatement
        : parseStatement({ table, format, config });
  if (suggestedColumns && wallet.kind === "card" && config && statement) {
    const { amount, direction, deposit, withdrawal } = config.columns;
    if (
      amount !== undefined &&
      direction === undefined &&
      deposit === undefined &&
      withdrawal === undefined &&
      statement.rows.reduce((total, row) => total + row.amount, 0n) > 0n
    ) {
      config.invertSign = true;
      statement = parseStatement({ table, format: "generic", config });
    }
  }
  return {
    fileSha256,
    encoding,
    table,
    detectedFormat,
    format,
    config,
    guessed: suggestedColumns !== null,
    suggestedColumns,
    unmappedDirection,
    statement,
  };
}

/** The external IDs among `externalIds` that the wallet already has. */
export async function storedExternalIds(
  db: Db,
  walletId: string,
  externalIds: readonly string[],
): Promise<Set<string>> {
  return new Set((await storedStatementBalances(db, walletId, externalIds)).keys());
}

/** The balances of the lines the wallet has under these external IDs. */
export async function storedStatementBalances(
  db: Db,
  walletId: string,
  externalIds: readonly string[],
): Promise<Map<string, Money | null>> {
  if (externalIds.length === 0) return new Map();
  const rows = await db.walletTransaction.findMany({
    where: { cancelledAt: null, walletId, externalId: { in: [...externalIds] } },
    select: { externalId: true, balanceAfter: true },
  });
  return new Map(rows.map((row) => [row.externalId, row.balanceAfter]));
}

const apiLineTiesSchema = z.record(z.string(), z.string());

/**
 * The external IDs among `rows` that name a line the wallet already has: stored under the same ID,
 * or fetched by the bank API and tied by date and amount (19-bank-api §3.3), whose wording differs
 * from the file's. `ties` (row → line of the API) are kept on the batch, so that a later file with
 * more lines of the same day and amount ties the same row to the same line.
 */
export async function knownStatementLines(
  db: Db,
  walletId: string,
  rows: readonly WalletTransactionDraft[],
): Promise<{ known: Set<string>; ties: Record<string, string> }> {
  const known = await storedExternalIds(
    db,
    walletId,
    rows.map((row) => row.externalId),
  );
  const ties: Record<string, string> = {};
  const unseen = rows.filter((row) => !known.has(row.externalId));
  if (unseen.length === 0) return { known, ties };
  const fetched = await db.walletTransaction.findMany({
    where: {
      cancelledAt: null,
      walletId,
      txnDate: { in: [...new Set(unseen.map((row) => row.txnDate))].map(toDbDate) },
      importBatch: { source: "api" },
    },
    select: { id: true, txnDate: true, amount: true, balanceAfter: true, descriptionRaw: true },
  });
  if (fetched.length === 0) return { known, ties };
  const lines = new Map(
    fetched.map((row) => [row.id, { ...row, txnDate: fromDbDate(row.txnDate) }]),
  );
  const tie = (externalId: string, lineId: string) => {
    if (!lines.delete(lineId)) return;
    known.add(externalId);
    ties[externalId] = lineId;
  };
  const batches = await db.importBatch.findMany({
    where: { walletId, cancelledAt: null, apiLineTies: { not: Prisma.DbNull } },
    orderBy: [{ executedAt: "asc" }, { id: "asc" }],
    select: { apiLineTies: true },
  });
  const unseenIds = new Set(unseen.map((row) => row.externalId));
  for (const { apiLineTies } of batches)
    for (const [externalId, lineId] of Object.entries(apiLineTiesSchema.parse(apiLineTies)))
      if (unseenIds.has(externalId) && !known.has(externalId)) tie(externalId, lineId);
  const { matched } = matchExistingLines(
    unseen.filter((row) => !known.has(row.externalId)),
    [...lines.values()],
  );
  for (const { draft, line } of matched) tie(draft.externalId, line.id);
  return { known, ties };
}

function slashDate(date: CalendarDate): string {
  return date.replaceAll("-", "/");
}

/**
 * The balance the wallet's statement stood at before `firstDate` (12-imports §3.4): the latest
 * stored line with a balance on or before that date (the last imported on the same day), else
 * the wallet's statement opening balance when it is dated on or before it.
 */
export async function balanceReference(
  db: Db,
  wallet: Pick<Wallet, "id" | "openingBalance" | "openingBalanceDate">,
  firstDate: CalendarDate,
): Promise<{ date: CalendarDate; balance: Money; opening: boolean } | null> {
  const latest = await db.walletTransaction.findFirst({
    where: {
      cancelledAt: null,
      walletId: wallet.id,
      balanceAfter: { not: null },
      txnDate: { lte: toDbDate(firstDate) },
    },
    orderBy: [{ txnDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { txnDate: true, balanceAfter: true },
  });
  if (latest && latest.balanceAfter !== null) {
    return { date: fromDbDate(latest.txnDate), balance: latest.balanceAfter, opening: false };
  }
  const { openingBalance, openingBalanceDate } = wallet;
  if (openingBalance === null || openingBalanceDate === null) return null;
  const date = fromDbDate(openingBalanceDate);
  return date <= firstDate ? { date, balance: openingBalance, opening: true } : null;
}

/**
 * Whether the file follows on from what the wallet has (12-imports §3.4): the first line's balance
 * against the balance before it. A warning, never a refusal. When the first line is already
 * `known` (a file overlapping the last one), the junction lies inside the file, whose own
 * continuity `parseStatement` checks. Runs before the lines are inserted.
 */
export async function crossBatchWarnings(
  db: Db,
  wallet: Pick<Wallet, "id" | "openingBalance" | "openingBalanceDate">,
  rows: readonly WalletTransactionDraft[],
  known: ReadonlySet<string>,
): Promise<string[]> {
  const first = rows[0];
  const firstBalance = first?.balanceAfter ?? null;
  if (first === undefined || firstBalance === null || known.has(first.externalId)) return [];
  const reference = await balanceReference(db, wallet, first.txnDate);
  if (reference === null || reference.balance + first.amount === firstBalance) return [];
  const where = `${slashDate(reference.date)} の残高 ${formatYen(reference.balance)}`;
  return [
    reference.opening
      ? `口座の明細の残高（${where}）と最初の行の残高がつながりません。明細の残高の設定と、取りこぼしがないかを確かめてください`
      : `前回の取込（${where}）と最初の行の残高がつながりません。取りこぼしがないか確かめてください`,
  ];
}

function toPreviewRow(row: WalletTransactionDraft, known: ReadonlySet<string>): PreviewRow {
  return {
    externalId: row.externalId,
    txnDate: row.txnDate,
    valueDate: row.valueDate ?? null,
    amount: row.amount,
    descriptionRaw: row.descriptionRaw,
    counterpartyRaw: row.counterpartyRaw ?? null,
    balanceAfter: row.balanceAfter ?? null,
    category: row.category ?? null,
    duplicate: known.has(row.externalId),
  };
}

/**
 * Reads a CSV file for the preview (12-imports §1.2) and writes nothing. Without a format (none
 * chosen, saved or detected), or with 汎用 and no mapping, the lines are empty and the first rows
 * of the file come back for the mapping editor.
 */
export async function previewCsvImport(db: Db, input: CsvImportInput): Promise<CsvImportPreview> {
  const data = parseCsvInput(input);
  const wallet = await loadCsvWallet(db, data.walletId);
  const reading = readCsvFile(wallet, data);
  const { statement } = reading;
  const { rows, carriedCount, carriedMessage } = await filterCarriedStatements(
    db,
    statement?.rows ?? [],
  );

  const { known } = await knownStatementLines(db, wallet.id, rows);
  const warnings = statement
    ? [...statement.warnings, ...(await crossBatchWarnings(db, wallet, rows, known))]
    : [];
  const imported = await db.importBatch.findFirst({
    where: { cancelledAt: null, fileSha256: reading.fileSha256 },
    select: { id: true, executedAt: true },
  });
  const directionValues = reading.config
    ? directionValuesOf(reading.table, reading.config, reading.config.directionValues)
    : [];
  const firstRow = rows.reduce(
    (first, row) => Math.min(first, rowNumberOf(row) ?? first),
    Infinity,
  );
  const summary = {
    firstRow:
      reading.config || reading.suggestedColumns
        ? (reading.config?.headerRows ?? reading.suggestedColumns?.headerRows ?? 0) + 1
        : Number.isFinite(firstRow)
          ? firstRow
          : 1,
    depositCount: 0,
    withdrawalCount: 0,
    deposit: 0n,
    withdrawal: 0n,
    ignoredCount: statement?.ignoredCount ?? 0,
  };
  for (const row of rows) {
    if (row.amount > 0n) {
      summary.depositCount++;
      summary.deposit += row.amount;
    } else if (row.amount < 0n) {
      summary.withdrawalCount++;
      summary.withdrawal -= row.amount;
    }
  }
  return {
    walletId: wallet.id,
    fileName: data.fileName,
    guessed: reading.guessed,
    suggestedColumns: reading.suggestedColumns,
    unmappedDirection: reading.unmappedDirection,
    directionError: statement?.directionError ?? null,
    directionValues,
    summary,
    fileSha256: reading.fileSha256,
    byteSize: data.bytes.byteLength,
    encoding: reading.encoding,
    format: reading.format,
    detectedFormat: reading.detectedFormat,
    config: reading.config,
    table: reading.table.slice(0, PREVIEW_ROWS),
    columnCount: reading.table.reduce((count, row) => Math.max(count, row.length), 0),
    rows: rows.slice(0, PREVIEW_ROWS).map((row) => toPreviewRow(row, known)),
    rowCount: rows.length,
    carriedCount,
    carriedMessage,
    duplicateCount: rows.filter((row) => known.has(row.externalId)).length,
    failures: statement?.failures ?? [],
    warnings,
    period: statement?.period ?? null,
    openingBalance: statement?.openingBalance ?? null,
    closingBalance: statement?.closingBalance ?? null,
    alreadyImported: imported ? { batchId: imported.id, executedAt: imported.executedAt } : null,
  };
}

/** One import at a time: what a file adds depends on what is stored (also taken by bank sync). */
export async function lockCsvImport(tx: Tx) {
  await lockCarriedPeriod(tx, "shared");
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('csv_import'))::text`;
}

/**
 * Imports a CSV file into a bank / card / other wallet in one transaction (12-imports §6.3): the
 * batch (the file's SHA-256 refuses a second import of the same file), the new lines as
 * `pending` (duplicates are counted and left alone), the format saved on the wallet when
 * `rememberFormat`, the hook (`finishImportBatch`) and the audit log. Failed rows are kept on the
 * batch and never become lines; a file without a readable line is refused before anything is
 * written.
 */
export async function importCsv(
  db: Db,
  input: CsvImportInput & { rememberFormat: boolean },
  options: ImportOptions,
): Promise<ImportOutcome> {
  const data = parseCsvInput(input);
  return runInTransaction(db, async (tx) => {
    await lockCsvImport(tx);
    const wallet = await loadCsvWallet(tx, data.walletId);
    const { table, fileSha256, format, config, statement, unmappedDirection } = readCsvFile(
      wallet,
      data,
    );
    if (unmappedDirection || statement?.directionError) {
      throw new SettingsError(statement?.directionError ?? "入金と出金の区分の列を選んでください", {
        field: "config.columns.direction",
      });
    }
    if (format === null) throw new SettingsError("取込形式を選んでください", { field: "format" });
    if (statement === null) {
      throw new SettingsError("列の対応を指定してください", { field: "config" });
    }
    if (statement.rows.length === 0) {
      throw new SettingsError("取り込める明細がありません。形式か列の対応を確かめてください", {
        field: "format",
      });
    }
    const imported = await tx.importBatch.findFirst({
      where: { cancelledAt: null, fileSha256 },
      select: { id: true },
    });
    if (imported) throw new SettingsError(ALREADY_IMPORTED, { field: "bytes" });
    const { rows, carriedCount, carriedMessage } = await filterCarriedStatements(
      tx,
      statement.rows,
    );
    const { known, ties } = await knownStatementLines(tx, wallet.id, rows);
    const warnings = [
      ...statement.warnings,
      ...(await crossBatchWarnings(tx, wallet, rows, known)),
    ];

    const batchId = newId();
    try {
      await tx.importBatch.create({
        data: {
          id: batchId,
          walletId: wallet.id,
          source: "csv",
          importer: format,
          originalName: data.fileName,
          fileSha256,
          sourceKey: statementSource(table, format, config)?.key ?? null,
          fileBytes: Buffer.from(data.bytes),
          periodFrom: statement.period ? toDbDate(statement.period.from) : null,
          periodTo: statement.period ? toDbDate(statement.period.to) : null,
          rowCount: statement.rows.length + statement.failures.length,
          failedCount: statement.failures.length,
          failures: toAuditJson(statement.failures),
          warnings,
          ...(Object.keys(ties).length ? { apiLineTies: ties } : {}),
          executedBy: options.actor,
          statementSender: options.statementSender ?? null,
          ...(options.now ? { executedAt: options.now } : {}),
        },
        select: { id: true },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new SettingsError(ALREADY_IMPORTED, { field: "bytes" });
      throw error;
    }
    const { created } = await insertWalletTransactions(tx, {
      walletId: wallet.id,
      importBatchId: batchId,
      drafts: rows.filter((row) => !known.has(row.externalId)),
    });
    const batch = await tx.importBatch.update({
      where: { id: batchId },
      data: {
        importedCount: created.length,
        duplicateCount: rows.length - created.length,
        warnings: carriedMessage ? [...warnings, carriedMessage] : warnings,
      },
      omit: { fileBytes: true, sourceKey: true },
    });
    if (data.rememberFormat) await saveWalletImporter(tx, wallet, format, config, options);
    await finishImportBatch(
      tx,
      { id: batchId, walletId: wallet.id, source: "csv" },
      created,
      options,
    );
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "import_batch.import",
      entity: "import_batch",
      entityId: batchId,
      after: { ...batch, transactionIds: created.length },
    });
    return {
      batchId,
      walletId: wallet.id,
      source: "csv",
      rowCount: batch.rowCount,
      importedCount: batch.importedCount,
      duplicateCount: batch.duplicateCount,
      ...(carriedCount ? { carriedCount, carriedMessage } : {}),
      failedCount: batch.failedCount,
      warnings: carriedMessage ? [...warnings, carriedMessage] : warnings,
      error: null,
    };
  });
}

// ---------------------------------------------------------------------------
// Shared by every source (CSV, Stripe, the bank APIs of v2)
// ---------------------------------------------------------------------------

function toTransactionRow(
  draft: WalletTransactionDraft,
  walletId: string,
  importBatchId: string,
): Prisma.WalletTransactionCreateManyInput {
  return {
    id: newId(),
    walletId,
    txnDate: toDbDate(draft.txnDate),
    valueDate: draft.valueDate ? toDbDate(draft.valueDate) : null,
    occurredAt: draft.occurredAt ?? null,
    amount: draft.amount,
    descriptionRaw: draft.descriptionRaw,
    counterpartyRaw: draft.counterpartyRaw ?? null,
    balanceAfter: draft.balanceAfter ?? null,
    category: draft.category ?? null,
    raw: draft.raw === undefined || draft.raw === null ? Prisma.DbNull : toAuditJson(draft.raw),
    externalId: draft.externalId,
    importBatchId,
    status: "pending",
  };
}

/**
 * Imports and syncs take this lock before checking duplicates or locking a wallet or fiscal year.
 * Journal imports and cancellations take it exclusively so writers see the committed state.
 */
export async function lockCarriedPeriod(tx: Tx, mode: "shared" | "exclusive") {
  await (mode === "shared"
    ? tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtext('journal_import'))::text`
    : tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('journal_import'))::text`);
}

async function carriedPeriod(db: Db) {
  const active = await db.journalImport.findFirst({
    where: { status: "registered" },
    select: { throughDate: true, fiscalYear: { select: { startDate: true } } },
  });
  if (!active) return null;
  const start = fromDbDate(active.fiscalYear.startDate);
  const through = fromDbDate(active.throughDate);
  return {
    includes: (date: CalendarDate) => date >= start && date <= through,
    notice: `${displayDate(through)} までは仕訳を引き継いだ期間です。明細を帳簿に入れられません`,
    message: (count: number) =>
      `${displayDate(through)} までは仕訳を引き継いだ期間のため、${count} 件を取り込みませんでした`,
  };
}

export async function assertStatementDate(tx: Tx, date: Date) {
  const day = fromDbDate(date);
  await lockCarriedPeriod(tx, "shared");
  const period = await carriedPeriod(tx);
  if (period?.includes(day)) throw new SettingsError(period.notice);
}

export async function filterCarriedStatements(db: Db, drafts: readonly WalletTransactionDraft[]) {
  const period = await carriedPeriod(db);
  const rows = drafts.filter((row) => !period?.includes(row.txnDate));
  const carriedCount = drafts.length - rows.length;
  const carriedMessage = period && carriedCount ? period.message(carriedCount) : null;
  return { rows, carriedCount, carriedMessage };
}

/**
 * Stores statement lines as `pending` (12-imports §3.3). A line whose external ID the wallet
 * already has is a duplicate: counted, never changed; within `drafts` the first of an external ID
 * wins. Inserting skips conflicts, so a concurrent import of the same lines is counted as
 * duplicates too. Returns the IDs of the lines actually created, in the order of `drafts`.
 */
export async function insertWalletTransactions(
  tx: Tx,
  params: { walletId: string; importBatchId: string; drafts: readonly WalletTransactionDraft[] },
) {
  await lockCarriedPeriod(tx, "shared");
  const {
    rows: drafts,
    carriedCount,
    carriedMessage,
  } = await filterCarriedStatements(tx, params.drafts);
  const { walletId, importBatchId } = params;
  const firsts = new Map<string, WalletTransactionDraft>();
  for (const draft of drafts) {
    if (draft.externalId === "") {
      throw new Error("insertWalletTransactions: a draft has no externalId");
    }
    if (!firsts.has(draft.externalId)) firsts.set(draft.externalId, draft);
  }
  const stored = await storedExternalIds(tx, walletId, [...firsts.keys()]);
  const data = [...firsts.values()]
    .filter((draft) => !stored.has(draft.externalId))
    .map((draft) => toTransactionRow(draft, walletId, importBatchId));
  if (data.length === 0)
    return { created: [], duplicateCount: drafts.length, carriedCount, carriedMessage };
  await tx.walletTransaction.createMany({ data, skipDuplicates: true });
  const rows = await tx.walletTransaction.findMany({
    where: { cancelledAt: null, id: { in: data.map((row) => row.id) } },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  const created = rows.map((row) => row.id);
  return { created, duplicateCount: drafts.length - created.length, carriedCount, carriedMessage };
}

/**
 * Ends an import inside its transaction: the only place that calls the `afterImport` hook (S5
 * registers the new lines by its rules here).
 */
export async function finishImportBatch(
  tx: Tx,
  batch: ImportBatchRef,
  created: string[],
  options: ImportOptions,
): Promise<void> {
  if (!options.afterImport) return;
  await options.afterImport(
    tx,
    { id: batch.id, walletId: batch.walletId, source: batch.source, transactionIds: [...created] },
    { actor: options.actor },
  );
}

async function cancellationBlockers(db: Db, id: string) {
  // Reopening clears the journal link, but a previously registered or matched line still has history.
  const records = await db.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT wt.id FROM wallet_transaction wt
    JOIN audit_log a ON a.entity_id = wt.id
    WHERE wt.import_batch_id = ${id} AND wt.cancelled_at IS NULL
      AND a.entity = 'wallet_transaction' AND a.action IN
        ('wallet_transaction.register','wallet_transaction.transfer','wallet_transaction.niho_app_match','wallet_transaction.allocate_deposit')`;
  const rows = await db.walletTransaction.groupBy({
    by: ["status"],
    where: {
      importBatchId: id,
      cancelledAt: null,
      OR: [
        { status: { notIn: ["pending", "ignored"] } },
        { id: { in: records.map((row) => row.id) } },
        { journalEntryId: { not: null } },
        { documentLinks: { some: {} } },
        { depositAllocations: { some: {} } },
        { manualTradeSettlements: { some: {} } },
        { payrollPayout: { isNot: null } },
        { expensePayments: { some: {} } },
        { expenseWait: { isNot: null } },
        { nihoAppBankMatch: { isNot: null } },
        { nihoAppRecord: { isNot: null } },
      ],
    },
    _count: { _all: true },
  });
  return rows.map((row) => ({ status: row.status, count: row._count._all }));
}

export async function cancelImportBatch(db: Db, id: string, reason: string, options: WriteOptions) {
  const note = z.string().trim().max(500).parse(reason);
  return runInTransaction(db, async (tx) => {
    await lockCarriedPeriod(tx, "exclusive");
    await tx.$queryRaw`SELECT id FROM import_batch WHERE id = ${id} FOR UPDATE`;
    const batch = await tx.importBatch.findUnique({
      where: { id },
      select: { source: true, cancelledAt: true },
    });
    if (batch?.source !== "csv" || batch.cancelledAt)
      throw new SettingsError("この取込は取り消せません");
    await tx.$queryRaw`SELECT id FROM wallet_transaction WHERE import_batch_id = ${id} ORDER BY id FOR UPDATE`;
    const blockers = await cancellationBlockers(tx, id);
    if (blockers.length)
      throw new SettingsError("登録・照合・証憑の記録があります。取込の結果を確認してください");
    const cancelledAt = new Date();
    const { count } = await tx.walletTransaction.updateMany({
      where: { importBatchId: id, cancelledAt: null },
      data: { cancelledAt },
    });
    await tx.importBatch.update({ where: { id }, data: { cancelledAt } });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "import_batch.cancel",
      entity: "import_batch",
      entityId: id,
      before: { cancelledAt: null },
      after: { cancelledAt, transactionCount: count },
      reason: note || null,
    });
    return count;
  });
}
