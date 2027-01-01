import {
  CORPORATE_SEGMENT_CODE,
  displayDate,
  formatYen,
  abs,
  isFoundingYear,
  type Side,
  type Money,
  type JournalLineInput,
} from "@niho-finance/ledger";
import type { Db } from "./audit";
import { fromDbDate } from "./dates";
import { replaceJournalEntry } from "./entries";
import { SettingsError } from "./errors";
import { postJournalEntryInTransaction, loadStoredEntry } from "./journal";
import { requireCompanyRow } from "./settings-read";
import {
  listAccounts,
  listWallets,
  listSubAccounts,
  listPartners,
  type WriteOptions,
} from "./settings";
import { runInTransaction, lockSettings } from "./transaction";

export interface OpeningBalanceLine {
  accountId: string;
  subAccountId?: string | null;
  partnerId?: string | null;
  side: Side;
  amount: Money;
}

export async function openingYear(db: Db) {
  const first = await db.fiscalYear.findFirst({ orderBy: { no: "asc" } });
  if (!first) throw new SettingsError("最初の期がまだありません。初期設定から作ってください");
  const company = await requireCompanyRow(db);
  const startDate = fromDbDate(first.startDate);
  if (isFoundingYear({ ...first, startDate }, fromDbDate(company.foundedOn)))
    throw new SettingsError("設立の期は初期設定の開始仕訳から登録してください");
  return first;
}

function blockedReason(year: Awaited<ReturnType<typeof openingYear>>) {
  if (year.lockedThrough)
    return `${displayDate(fromDbDate(year.lockedThrough))} まで締めているので、開始残高を直せません。月次の締めを戻してから直してください`;
  return year.status === "open" ? null : "決算を進めているため、開始残高を直せません";
}

export async function currentOpening(db: Db, year: Awaited<ReturnType<typeof openingYear>>) {
  const entries = await db.journalEntry.findMany({
    where: { fiscalYearId: year.id, entryDate: year.startDate, kind: "opening", status: "posted" },
    select: { id: true },
  });
  if (entries.length > 1)
    throw new SettingsError("開始残高の仕訳が複数あります。仕訳帳を確認してください");
  return entries[0] ? loadStoredEntry(db, entries[0].id) : null;
}

export async function loadOpeningBalance(db: Db) {
  const year = await openingYear(db);
  const [entry, accounts, subs, partners, wallets] = await Promise.all([
    currentOpening(db, year),
    listAccounts(db),
    listSubAccounts(db),
    listPartners(db),
    listWallets(db),
  ]);
  return {
    no: year.no,
    startDate: fromDbDate(year.startDate),
    blockedReason: blockedReason(year),
    entryId: entry?.id ?? null,
    lines:
      entry?.lines.map(({ accountId, subAccountId, partnerId, side, amount }) => ({
        accountId,
        subAccountId,
        partnerId,
        side,
        amount,
      })) ?? [],
    accounts: accounts
      .filter((a) => ["asset", "liability", "equity"].includes(a.kind))
      .map(({ id, name, kind, isActive, code }) => ({ id, name, kind, isActive, code })),
    subs: subs.map(({ id, name, accountId, isActive }) => ({ id, name, accountId, isActive })),
    partners: partners.map(({ id, name, isActive }) => ({ id, name, isActive })),
    wallets: wallets
      .filter((w) => w.isActive)
      .map(({ accountId, subAccountId, openingBalance }) => ({
        accountId,
        subAccountId,
        openingBalance,
      })),
  };
}

export type OpeningBalanceView = Awaited<ReturnType<typeof loadOpeningBalance>>;

function lineKey(line: OpeningBalanceLine) {
  return JSON.stringify([line.accountId, line.subAccountId ?? null, line.partnerId ?? null]);
}

export async function buildOpeningLines(
  db: Db,
  rows: readonly OpeningBalanceLine[],
): Promise<JournalLineInput[]> {
  if (!Array.isArray(rows) || !rows.length) throw new SettingsError("開始残高を入力してください");
  const [accounts, subs, partners, segment] = await Promise.all([
    db.account.findMany({ select: { id: true, name: true, kind: true, isActive: true } }),
    db.subAccount.findMany({ where: { isActive: true }, select: { id: true, accountId: true } }),
    db.partner.findMany({ where: { isActive: true, mergedIntoId: null }, select: { id: true } }),
    db.segment.findUnique({ where: { code: CORPORATE_SEGMENT_CODE } }),
  ]);
  if (!segment?.isActive) throw new SettingsError("セグメント「共通」を確認してください");
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const keys = new Set<string>();
  let difference = 0n;
  const lines = rows.map((row: OpeningBalanceLine) => {
    if (!row) throw new SettingsError("開始残高の行を確認してください");
    const account = byId.get(row.accountId);
    if (!account?.isActive) throw new SettingsError("有効な勘定科目を選んでください");
    if (account.kind === "revenue" || account.kind === "expense")
      throw new SettingsError(`「${account.name}」は損益の科目なので、開始残高に入れられません`);
    if (account.kind === "internal") throw new SettingsError("内部科目は開始残高に入れられません");
    if (
      row.subAccountId !== null &&
      row.subAccountId !== undefined &&
      !subs.some((s) => s.id === row.subAccountId && s.accountId === account.id)
    )
      throw new SettingsError("補助科目を選び直してください");
    if (
      row.partnerId !== null &&
      row.partnerId !== undefined &&
      !partners.some((p) => p.id === row.partnerId)
    )
      throw new SettingsError("取引先を選び直してください");
    if (typeof row.amount !== "bigint" || row.amount < 1n)
      throw new SettingsError("金額は 1 円以上の整数で入力してください");
    if (row.side !== "debit" && row.side !== "credit")
      throw new SettingsError("借方・貸方を確認してください");
    const key = lineKey(row);
    if (keys.has(key)) throw new SettingsError("同じ科目・補助科目・取引先の行が重なっています");
    keys.add(key);
    difference += row.side === "debit" ? row.amount : -row.amount;
    return {
      accountId: row.accountId,
      subAccountId: row.subAccountId,
      partnerId: row.partnerId,
      side: row.side,
      amount: row.amount,
      taxCategoryCode: "na",
      taxAmount: 0n,
      segmentId: segment.id,
    };
  });
  if (difference !== 0n)
    throw new SettingsError(
      `借方と貸方の合計が ${formatYen(abs(difference))} 円違います。旧ソフトの貸借対照表の期首残高と見比べてください`,
    );
  return lines;
}

async function saveOpeningBalance(
  db: Db,
  rows: readonly OpeningBalanceLine[],
  { actor }: WriteOptions,
  target: { no: number; startDate: string } | { entryId: string; reason: string },
) {
  const options = { actor, carriedOpening: true } as const;
  const correction = "entryId" in target ? target : null;
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "fiscalYears");
    const first = await openingYear(tx);
    await tx.$queryRaw`SELECT "id" FROM "fiscal_year" WHERE "id" = ${first.id} FOR UPDATE`;
    const year = await tx.fiscalYear.findUniqueOrThrow({ where: { id: first.id } });
    const blocked = blockedReason(year);
    if (blocked) throw new SettingsError(blocked);
    const entryDate = fromDbDate(year.startDate);
    // The table was confirmed for one year; its first day can move until the first entry.
    if ("startDate" in target && (target.no !== year.no || target.startDate !== entryDate))
      throw new SettingsError("期の番号か開始日が変わりました。画面を読み込み直してください");
    const original = await currentOpening(tx, year);
    if (!correction && original) throw new SettingsError("開始残高はすでに登録しています");
    if (correction && original?.id !== correction.entryId)
      throw new SettingsError("開始残高が変わりました。画面を読み込み直してください");
    const lines = await buildOpeningLines(tx, rows);
    const post = () =>
      postJournalEntryInTransaction(
        tx,
        {
          fiscalYearId: year.id,
          entryDate,
          kind: "opening",
          sourceKind: "system",
          description: "開始残高",
          lines,
        },
        options,
      );
    if (!correction || !original) return post();
    const reason = typeof correction.reason === "string" ? correction.reason.trim() : "";
    if (!reason) throw new SettingsError("訂正の理由を入力してください");
    const previous = new Map(original.lines.map((line) => [lineKey(line), line]));
    if (
      previous.size === rows.length &&
      rows.every((row) => {
        const old = previous.get(lineKey(row));
        return old?.side === row.side && old.amount === row.amount;
      })
    )
      throw new SettingsError("開始残高に変更がありません");
    return (await replaceJournalEntry(tx, original.id, entryDate, reason, options, post))
      .replacement;
  });
}

export function postOpeningBalance(
  db: Db,
  rows: readonly OpeningBalanceLine[],
  options: WriteOptions & { no: number; startDate: string },
) {
  return saveOpeningBalance(db, rows, options, { no: options.no, startDate: options.startDate });
}

export function correctOpeningBalance(
  db: Db,
  rows: readonly OpeningBalanceLine[],
  options: WriteOptions & { entryId: string; reason: string },
) {
  return saveOpeningBalance(db, rows, options, {
    entryId: options.entryId,
    reason: options.reason,
  });
}
