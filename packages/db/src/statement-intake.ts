import {
  CSV_FORMATS,
  guessGenericColumns,
  parseStatement,
  statementSource,
  type CsvFormatKey,
  type ParsedStatement,
} from "@niho-finance/importers";
import type { CalendarDate } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { SettingsError } from "./errors";
import {
  balanceReference,
  crossBatchWarnings,
  CSV_WALLET_KINDS,
  filterCarriedStatements,
  importCsv,
  isCsvFormatKey,
  knownStatementLines,
  loadCsvWallet,
  lockCsvImport,
  readCsvFile,
  readCsvSections,
  readGenericCsvConfig,
  storedStatementBalances,
  type ImportOptions,
  type ImportOutcome,
} from "./imports";
import type { Wallet } from "./prisma";
import { runInTransaction } from "./transaction";

export type StatementIntakeStatus = "ready" | "duplicate" | "wallet" | "review" | "unreadable";
type Choice = Pick<Wallet, "id" | "name">;

export interface StatementInspection {
  /** In a format of its own, or in the layout an earlier import of a wallet had. */
  recognized: boolean;
  /** A statement of an account with no lines in the period: nothing to import. */
  empty: boolean;
  section: number;
  sectionCount: number;
  status: StatementIntakeStatus;
  wallet: Choice | null;
  candidates: Choice[];
  accountLabel: string | null;
  /** The account number cannot be read, or is not the one of the wallet's earlier files. */
  accountProblem: string | null;
  period: { from: CalendarDate; to: CalendarDate } | null;
  rowCount: number;
  reason: string | null;
  imported: { batchId: string; executedAt: Date } | null;
}

/** How many accounts of the file have something to import; `null` when it is not a statement. */
export function countStatementSections(inspections: readonly StatementInspection[]): number | null {
  if (!inspections.length || !inspections.every(({ recognized }) => recognized)) return null;
  return inspections.filter(({ empty }) => !empty).length;
}

export interface StatementFileInput {
  fileName: string;
  bytes: Uint8Array;
  walletId?: string | null;
  section?: number;
}

type Section = ReturnType<typeof readCsvSections>[number];
type Reading = ReturnType<typeof readCsvFile>;
type Candidate = {
  wallet: Wallet;
  reading: Reading;
  /** The key of the file is one this wallet has imported. */
  matches: boolean;
  /** At least 3 lines of the file are already in the wallet, and none contradicts its balance. */
  overlaps: boolean;
  /** Whether the file starts at the wallet's balance; `null` when either is unknown. */
  follows: boolean | null;
  /** The account number cannot be read, or is not the one of the wallet's earlier files. */
  accountProblem: string | null;
  warning: string | undefined;
};

function choice({ id, name }: Choice): Choice {
  return { id, name };
}

function fits(wallet: Wallet, format: CsvFormatKey | null) {
  return (
    format === null ||
    CSV_FORMATS.some((item) => item.key === format && item.walletKinds.includes(wallet.kind))
  );
}

async function compare(
  db: Db,
  wallet: Wallet,
  reading: Reading,
  matches: boolean,
): Promise<Candidate> {
  const { rows, carriedMessage } = await filterCarriedStatements(db, reading.statement?.rows ?? []);
  const { known } = await knownStatementLines(db, wallet.id, rows);
  // Lines the bank API brought are matched by date and amount only, which says nothing of the
  // account: the overlap counts the lines of earlier files alone.
  const stored = await storedStatementBalances(
    db,
    wallet.id,
    rows.map((row) => row.externalId),
  );
  const same = rows.filter((row) => stored.has(row.externalId));
  const contradicts = same.some((row) => {
    const balance = stored.get(row.externalId) ?? null;
    return balance !== null && (row.balanceAfter ?? balance) !== balance;
  });
  const first = rows[0];
  let follows: boolean | null = null;
  if (first && first.balanceAfter !== null && first.balanceAfter !== undefined) {
    const before = first.balanceAfter - first.amount;
    const reference = await balanceReference(db, wallet, first.txnDate);
    follows = reference && before !== 0n ? reference.balance === before : null;
  }
  const warnings = await crossBatchWarnings(db, wallet, rows, known);
  return {
    wallet,
    reading,
    matches,
    overlaps: same.length >= 3 && !contradicts,
    follows,
    accountProblem: null,
    warning: warnings[0] ?? carriedMessage ?? undefined,
  };
}

function decide(candidates: Candidate[]): Candidate | undefined {
  const accounts = candidates.filter((c) => c.matches && c.reading.format === "gmo_aozora_zengin");
  if (accounts.length) return accounts.length === 1 ? accounts[0] : undefined;
  const overlapping = candidates.filter((c) => c.overlaps);
  if (overlapping.length) return overlapping.length === 1 ? overlapping[0] : undefined;
  // A balance decides only when it rules every other wallet out, not when theirs are unknown.
  const following = candidates.filter((c) => c.follows);
  if (following.length === 1 && candidates.every((c) => c.follows !== null)) return following[0];
  if (candidates.length === 1 && candidates[0]?.matches) return candidates[0];
  return undefined;
}

function reviewReason({ reading, warning, accountProblem }: Candidate): string | null {
  const { statement, format, detectedFormat, guessed, unmappedDirection } = reading;
  if (unmappedDirection || statement?.directionError) return "入金と出金の区分を確かめてください";
  if (guessed) return "列の対応を推定しました";
  if (detectedFormat && format !== detectedFormat) return "取込形式を確かめてください";
  if (!statement || (format !== "generic" && format !== detectedFormat))
    return "取込形式と列の対応を確かめてください";
  if (accountProblem) return accountProblem;
  if (statement.failures.length) return "読めない行が " + statement.failures.length + " 行あります";
  if (!statement.rows.length) return "取り込める明細がありません";
  return statement.warnings[0] ?? warning ?? null;
}

/** Two lines or more with a date, a description and an amount to choose from. */
function looksLikeTable(table: string[][]): boolean {
  return table.filter((row) => row.filter((cell) => cell.trim()).length >= 3).length >= 2;
}

function summary(statement: ParsedStatement | null) {
  return { period: statement?.period ?? null, rowCount: statement?.rows.length ?? 0 };
}

async function inspectSection(
  db: Db,
  input: StatementFileInput,
  file: Section,
  wallets: Wallet[],
  keys: Map<string, Set<string>>,
): Promise<StatementInspection> {
  const { table, detectedFormat, section, sectionCount } = file;
  const header = detectedFormat ? null : guessGenericColumns(table);
  const format = detectedFormat ?? (header ? "generic" : null);
  const source = format && statementSource(table, format, header);
  const parsed = detectedFormat ? parseStatement({ table, format: detectedFormat }) : null;
  const base = {
    recognized: detectedFormat !== null && detectedFormat !== "generic",
    empty: false,
    section,
    sectionCount,
    wallet: null,
    candidates: [],
    accountLabel: source?.accountLabel ?? null,
    accountProblem: null,
    ...summary(parsed),
    imported: null,
  };
  const unreadable = (reason: string): StatementInspection => ({
    ...base,
    status: "unreadable",
    reason,
  });
  if (!wallets.length) return unreadable("取り込める口座がありません");
  if (!table.some((row) => row.some((cell) => cell.trim()))) return unreadable("ファイルが空です");
  const imported = await db.importBatch.findFirst({
    where: { cancelledAt: null, fileSha256: file.fileSha256 },
    select: {
      id: true,
      executedAt: true,
      sourceKey: true,
      wallet: { select: { id: true, name: true } },
    },
  });
  if (imported) {
    const wallet = wallets.find(({ id }) => id === imported.wallet.id);
    const saved = wallet && readGenericCsvConfig(wallet.importerConfig);
    const key = statementSource(table, "generic", saved ?? header)?.key;
    return {
      ...base,
      recognized: base.recognized || (imported.sourceKey !== null && imported.sourceKey === key),
      status: "duplicate",
      reason: null,
      wallet: imported.wallet,
      imported: { batchId: imported.id, executedAt: imported.executedAt },
    };
  }
  if (detectedFormat === "gmo_aozora_zengin" && !parsed?.rows.length && !parsed?.failures.length)
    return { ...unreadable("この期間の明細はありません"), empty: true };

  const selected = input.walletId ? await loadCsvWallet(db, input.walletId) : null;
  const pool = selected && fits(selected, detectedFormat) ? [selected] : wallets;
  const candidates: Candidate[] = [];
  // Never decided on, but still offered: a bank may change its layout or its account numbers.
  const others: Wallet[] = [];
  let readable = false;
  let firstReading: ParsedStatement | null = parsed;
  for (const wallet of pool) {
    const saved = isCsvFormatKey(wallet.importer) ? wallet.importer : null;
    if (!fits(wallet, detectedFormat)) continue;
    const chosen = wallet.id === selected?.id;
    if (!fits(wallet, saved) || (!chosen && format && saved && saved !== format)) {
      others.push(wallet);
      continue;
    }
    const reading = readCsvFile(
      wallet,
      { bytes: input.bytes, section, format: null, config: null },
      file,
      parsed,
    );
    if (reading.statement?.rows.length) {
      readable = true;
      firstReading ??= reading.statement;
    }
    const key =
      reading.format === detectedFormat && detectedFormat
        ? source?.key
        : reading.format && statementSource(table, reading.format, reading.config ?? header)?.key;
    const previous = keys.get(wallet.id);
    const matches = !!key && !!previous?.has(key);
    if (matches) base.recognized = true;
    if (!chosen && key && previous?.size && !matches) {
      others.push(wallet);
      continue;
    }
    const candidate = await compare(db, wallet, reading, matches);
    if (reading.format === "gmo_aozora_zengin" && !matches) {
      if (!key) candidate.accountProblem = "口座番号を読めません";
      else if ([...(previous ?? [])].some((item) => item.startsWith("account:")))
        candidate.accountProblem = "前回までと口座番号が違います";
    }
    candidates.push(candidate);
  }
  // A table whose headings say nothing still goes on: its columns are set by hand on the review.
  if (!selected && !format && !readable && !looksLikeTable(table))
    return unreadable("明細の形式を判別できません");
  const decided = selected
    ? candidates.find((c) => c.wallet.id === selected.id)
    : decide(candidates);
  if (decided) {
    const reason = reviewReason(decided);
    return {
      ...base,
      ...summary(decided.reading.statement),
      wallet: choice(decided.wallet),
      accountProblem: decided.accountProblem,
      status: reason ? "review" : "ready",
      reason,
    };
  }
  if (!candidates.length && !others.length) return unreadable("取り込める口座がありません");
  candidates.sort((a, b) => Number(b.matches) - Number(a.matches));
  return {
    ...base,
    ...summary(firstReading),
    status: "wallet",
    candidates: [...candidates.map((c) => c.wallet), ...others].map(choice),
    reason: selected ? "口座の種類と取込形式が合いません" : "口座を選んでください",
  };
}

export async function inspectStatementFile(
  db: Db,
  input: StatementFileInput,
): Promise<StatementInspection[]> {
  if (input.bytes.some((byte) => byte < 32 && ![9, 10, 13, 26].includes(byte))) {
    if (input.section !== undefined && input.section !== 0) {
      throw new SettingsError("ファイルにこの口座の明細がありません", { field: "section" });
    }
    return [
      {
        recognized: false,
        empty: false,
        section: 0,
        sectionCount: 1,
        status: "unreadable",
        wallet: null,
        candidates: [],
        accountLabel: null,
        accountProblem: null,
        period: null,
        rowCount: 0,
        reason: "明細のファイルを読み取れません",
        imported: null,
      },
    ];
  }
  const sections = readCsvSections(input.bytes, input.section);
  const wallets = await db.wallet.findMany({
    where: { isActive: true, kind: { in: [...CSV_WALLET_KINDS] } },
    orderBy: { id: "asc" },
  });
  const batches = await db.importBatch.findMany({
    where: {
      source: "csv",
      cancelledAt: null,
      sourceKey: { not: null },
      walletId: input.walletId ?? { in: wallets.map((w) => w.id) },
    },
    select: { walletId: true, sourceKey: true },
    distinct: ["walletId", "sourceKey"],
  });
  const keys = new Map<string, Set<string>>();
  for (const { walletId, sourceKey } of batches) {
    if (!sourceKey) continue;
    const set = keys.get(walletId) ?? new Set<string>();
    set.add(sourceKey);
    keys.set(walletId, set);
  }
  const results: StatementInspection[] = [];
  for (const file of sections) {
    if (input.section !== undefined && file.section !== input.section) continue;
    results.push(await inspectSection(db, input, file, wallets, keys));
  }
  return results;
}

export async function intakeStatementFile(
  db: Db,
  input: StatementFileInput & { section: number },
  options: ImportOptions,
): Promise<{ inspection: StatementInspection; outcome: ImportOutcome | null }> {
  return runInTransaction(db, async (tx) => {
    await lockCsvImport(tx);
    const [inspection] = await inspectStatementFile(tx, input);
    if (!inspection) throw new SettingsError("ファイルにこの口座の明細がありません");
    if (inspection.status !== "ready" || !inspection.wallet) return { inspection, outcome: null };
    const outcome = await importCsv(
      tx,
      { ...input, walletId: inspection.wallet.id, rememberFormat: true },
      options,
    );
    return { inspection, outcome };
  });
}
