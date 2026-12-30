import {
  addDays,
  displayDate,
  formatYen,
  isCalendarDate,
  partnerNameKey,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { lockCarriedPeriod } from "./imports";
import { type ActorOptions } from "./journal";
import { lockTrade } from "./manual-trades";
import {
  buildOpeningLines,
  currentOpening,
  openingYear,
  correctOpeningBalance,
  type OpeningBalanceLine,
} from "./opening-balance";
import type { ManualOpenTradeDirection } from "./prisma";
import { createPartner } from "./settings";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import { tradeOrigin } from "./trade-origin";

export interface CarriedTradeInput {
  direction?: ManualOpenTradeDirection;
  partnerName: string;
  accountId: string;
  occurredOn: CalendarDate;
  dueDate: CalendarDate;
  amount: Money;
  title: string;
  sourceNumber?: string | null;
}

const active = { journalEntryId: null, cancelEntryId: null, voidedAt: null };
export async function assertNoCarriedTrades(tx: Tx) {
  if (await tx.manualOpenTrade.count({ where: active }))
    throw new SettingsError("売掛金・買掛金の引き継ぎがあります。先に取り消してください");
}

export async function carriedTradeCutoff(db: Db) {
  const [registered, first] = await Promise.all([
    db.journalImport.findFirst({ where: { status: "registered" }, select: { throughDate: true } }),
    db.fiscalYear.findFirst({ orderBy: { no: "asc" }, select: { startDate: true } }),
  ]);
  if (!first) throw new SettingsError("最初の期がまだありません。初期設定から作ってください");
  const start = fromDbDate(first.startDate);
  return {
    start,
    date: registered ? fromDbDate(registered.throughDate) : addDays(start, -1),
    imported: !!registered,
  };
}

async function loadBook(db: Db) {
  const year = await openingYear(db);
  const opening = await currentOpening(db, year);
  if (!opening) throw new SettingsError("先に開始残高を登録してください");
  const cutoff = await carriedTradeCutoff(db);
  const [accounts, trades, partners, lines] = await Promise.all([
    db.account.findMany({
      where: { kind: { in: ["asset", "liability"] }, isCashLike: false },
      orderBy: { code: "asc" },
      select: { id: true, name: true, code: true, kind: true, isActive: true },
    }),
    db.manualOpenTrade.findMany({
      where: active,
      include: { journalEntry: true, partner: { select: { name: true } } },
      orderBy: [{ dueDate: "asc" }, { id: "asc" }],
    }),
    db.partner.findMany({ select: { id: true, name: true, isActive: true, mergedIntoId: true } }),
    cutoff.imported
      ? db.journalLine.groupBy({
          by: ["accountId", "side"],
          where: {
            journalEntry: { entryDate: { gte: year.startDate, lte: toDbDate(cutoff.date) } },
          },
          _sum: { amount: true },
        })
      : [],
  ]);
  const balances = new Map<string, Money>();
  for (const line of cutoff.imported
    ? lines.map((row) => ({ ...row, amount: row._sum.amount ?? 0n }))
    : opening.lines) {
    balances.set(
      line.accountId,
      (balances.get(line.accountId) ?? 0n) + (line.side === "debit" ? line.amount : -line.amount),
    );
  }
  const totals = new Map<string, Money>();
  for (const trade of trades)
    if (trade.accountId)
      totals.set(trade.accountId, (totals.get(trade.accountId) ?? 0n) + trade.amount);
  const summary = accounts
    .map((account) => {
      const balance = (balances.get(account.id) ?? 0n) * (account.kind === "asset" ? 1n : -1n);
      const carried = totals.get(account.id) ?? 0n;
      return { ...account, balance, carried, difference: balance - carried };
    })
    .filter((row) => row.balance !== 0n || row.carried !== 0n);
  const canonical = new Map(partners.map((row) => [row.id, row.mergedIntoId ?? row.id]));
  const openingLines = mergeOpeningLines(opening.lines, canonical);
  const splitReason = cutoff.imported
    ? "仕訳を引き継いだ帳簿では、開始残高を分けられません"
    : year.lockedThrough
      ? "締めた月があるため、開始残高を分けられません"
      : year.status !== "open"
        ? "決算を進めているため、開始残高を分けられません"
        : await buildOpeningLines(db, openingLines).then(
            () => null,
            (error: unknown) => {
              if (!(error instanceof SettingsError)) throw error;
              return `開始残高を分けられません。${error.message}`;
            },
          );
  return { cutoff, opening, openingLines, summary, trades, partners, canonical, splitReason };
}

export async function loadCarriedTrades(db: Db) {
  const { cutoff, summary, trades, splitReason } = await loadBook(db);
  return {
    cutoff,
    summary,
    splitReason,
    trades: trades.map((trade) => ({
      id: trade.id,
      partnerName: trade.partner.name,
      dueDate: fromDbDate(trade.dueDate),
      amount: trade.amount,
      balance: trade.balance,
      ...tradeOrigin(trade),
    })),
  };
}

type Book = Awaited<ReturnType<typeof loadBook>>;
function checkRows(book: Book, inputs: readonly CarriedTradeInput[]) {
  if (!inputs.length) throw new SettingsError("取引を入力してください");
  const names = new Map<string, Set<string>>();
  const enabled = new Set(
    book.partners.filter((row) => row.isActive && !row.mergedIntoId).map((row) => row.id),
  );
  for (const partner of book.partners) {
    const key = partnerNameKey(partner.name);
    const ids = names.get(key) ?? new Set<string>();
    ids.add(partner.mergedIntoId ?? partner.id);
    names.set(key, ids);
  }
  const { canonical } = book;
  const numbers = new Set<string>();
  const numberKey = (id: string, no: string, amount: Money) =>
    JSON.stringify([id, no, amount.toString()]);
  for (const trade of book.trades)
    if (trade.sourceNumber)
      numbers.add(
        numberKey(
          canonical.get(trade.partnerId) ?? trade.partnerId,
          trade.sourceNumber,
          trade.amount,
        ),
      );
  const newPartners = new Map<string, string>();
  const summary = book.summary.map((row) => ({ ...row }));
  const errors: { row: number; reason: string }[] = [];
  const rows = inputs.flatMap((input, index) => {
    const partnerName = input.partnerName.trim();
    const key = partnerNameKey(partnerName);
    const ids = names.get(key);
    const partnerId = ids?.values().next().value;
    const account = summary.find((row) => row.id === input.accountId);
    const direction: ManualOpenTradeDirection =
      account?.kind === "asset" ? "receivable" : "payable";
    const title = input.title.trim();
    const sourceNumber = input.sourceNumber?.trim() || null;
    const reasons: string[] = [];
    if (!key || partnerName.length > 200) reasons.push("取引先を確認してください");
    else if (ids && (ids.size !== 1 || !partnerId || !enabled.has(partnerId)))
      reasons.push("取引先を一つに特定できません。有効な取引先の名前を確認してください");
    if (
      !account?.isActive ||
      account.balance <= 0n ||
      (input.direction && input.direction !== direction)
    )
      reasons.push("向きと残高のある科目を確認してください");
    if (!isCalendarDate(input.occurredOn) || input.occurredOn > book.cutoff.date)
      reasons.push(`発生日は ${displayDate(book.cutoff.date)} 以前にしてください`);
    if (!isCalendarDate(input.dueDate) || input.dueDate < input.occurredOn)
      reasons.push("期日は発生日以後にしてください");
    if (
      typeof input.amount !== "bigint" ||
      input.amount < 1n ||
      input.amount > 9223372036854775807n
    )
      reasons.push("金額は 1 円以上の整数で入力してください");
    if (!title) reasons.push("内容を入力してください");
    if (!reasons.length && sourceNumber) {
      const duplicate = numberKey(partnerId ?? key, sourceNumber, input.amount);
      if (numbers.has(duplicate)) reasons.push("同じ取引先・請求番号・金額の取引があります");
      numbers.add(duplicate);
    }
    if (reasons.length || !account) {
      errors.push({ row: index + 1, reason: reasons.join("。") });
      return [];
    }
    if (!partnerId) newPartners.set(key, partnerName);
    account.carried += input.amount;
    account.difference -= input.amount;
    return [{ ...input, direction, partnerId, key, title, sourceNumber, row: index + 1 }];
  });
  for (const account of summary) {
    if (account.difference >= 0n) continue;
    const affected = rows.filter((row) => row.accountId === account.id);
    if (!affected.length) continue;
    const label = book.cutoff.imported ? `${displayDate(book.cutoff.date)} の残高` : "開始残高";
    errors.push({
      row: affected[affected.length - 1]!.row,
      reason: `「${account.name}」の引き継ぎの合計が、${label}より ${formatYen(-account.difference)} 円多くなります。金額か${label}を確かめてください`,
    });
  }
  const canSplit =
    !book.splitReason &&
    book.openingLines.some(
      (line) => !line.partnerId && rows.some((row) => row.accountId === line.accountId),
    );
  return { rows, errors, summary, newPartners, canSplit };
}

export async function previewCarriedTrades(db: Db, inputs: readonly CarriedTradeInput[]) {
  const book = await loadBook(db);
  const { rows, errors, summary, newPartners, canSplit } = checkRows(book, inputs);
  return {
    errors,
    summary,
    canSplit,
    splitReason: book.splitReason,
    newPartnerCount: newPartners.size,
    count: inputs.length,
    total: rows.reduce((sum, row) => sum + row.amount, 0n),
    missingNumbers: rows.filter((row) => !row.sourceNumber).length,
  };
}

/** The opening rows with merged partners replaced by the partner in use, one row per key. */
function mergeOpeningLines(
  lines: readonly OpeningBalanceLine[],
  canonical: ReadonlyMap<string, string>,
): OpeningBalanceLine[] {
  const merged = new Map<string, OpeningBalanceLine>();
  for (const line of lines) {
    const partnerId = line.partnerId ? (canonical.get(line.partnerId) ?? line.partnerId) : null;
    const { accountId, subAccountId, side, amount } = line;
    const key = JSON.stringify([accountId, subAccountId ?? null, partnerId]);
    const row = merged.get(key);
    if (row) row.amount += row.side === side ? amount : -amount;
    else merged.set(key, { accountId, subAccountId, partnerId, side, amount });
  }
  return signedLines([...merged.values()]);
}

function signedLines(lines: readonly OpeningBalanceLine[]): OpeningBalanceLine[] {
  return lines
    .filter((row) => row.amount !== 0n)
    .map((row) =>
      row.amount < 0n
        ? { ...row, side: row.side === "debit" ? "credit" : "debit", amount: -row.amount }
        : row,
    );
}

// Preserve each subaccount and use already assigned amounts before splitting the remainder.
function splitOpening(
  lines: readonly OpeningBalanceLine[],
  trades: readonly {
    accountId: string;
    partnerId: string;
    amount: Money;
    direction: ManualOpenTradeDirection;
  }[],
) {
  const result = lines.map((line) => ({ ...line }));
  let changed = false;
  const assigned = new Map<string, Money>();
  for (const trade of trades) {
    const side = trade.direction === "receivable" ? "debit" : "credit";
    const key = JSON.stringify([trade.accountId, trade.partnerId]);
    if (!assigned.has(key))
      assigned.set(
        key,
        result
          .filter(
            (line) => line.accountId === trade.accountId && line.partnerId === trade.partnerId,
          )
          .reduce((sum, line) => sum + (line.side === side ? line.amount : -line.amount), 0n),
      );
    const existing = assigned.get(key)!;
    // A balance already assigned the other way round is carried over with the trade.
    let needed = trade.amount - existing;
    assigned.set(key, existing > trade.amount ? existing - trade.amount : 0n);
    for (const line of result) {
      if (needed <= 0n) break;
      if (
        line.accountId !== trade.accountId ||
        line.partnerId ||
        line.side !== side ||
        line.amount === 0n
      )
        continue;
      const share = needed < line.amount ? needed : line.amount;
      const target = result.find(
        (row) =>
          row.accountId === line.accountId &&
          row.subAccountId === line.subAccountId &&
          row.partnerId === trade.partnerId,
      );
      if (target) target.amount += target.side === side ? share : -share;
      else result.push({ ...line, partnerId: trade.partnerId, amount: share });
      line.amount -= share;
      needed -= share;
      changed = true;
    }
  }
  return changed ? signedLines(result) : null;
}

export function registerCarriedTrades(
  db: Db,
  inputs: readonly CarriedTradeInput[],
  options: ActorOptions & { splitOpening?: boolean },
) {
  return runInTransaction(db, async (tx) => {
    await lockCarriedPeriod(tx, "exclusive");
    await lockSettings(tx, "fiscalYears");
    await lockSettings(tx, "partners");
    const first = await openingYear(tx);
    await tx.$queryRaw`SELECT id FROM fiscal_year WHERE id=${first.id} FOR UPDATE`;
    const book = await loadBook(tx);
    const { rows, errors, newPartners, canSplit } = checkRows(book, inputs);
    if (errors.length)
      throw new SettingsError(errors.map((e) => `${e.row} 行目 ${e.reason}`).join("\n"));
    if (options.splitOpening && book.splitReason) throw new SettingsError(book.splitReason);
    const created = new Map<string, string>();
    for (const [key, name] of newPartners) {
      const partner = await createPartner(tx, { name, kind: "both" }, options);
      created.set(key, partner.id);
    }
    const trades = [];
    for (const row of rows) {
      const trade = await tx.manualOpenTrade.create({
        data: {
          id: newId(),
          direction: row.direction,
          accountId: row.accountId,
          partnerId: row.partnerId ?? created.get(row.key)!,
          occurredOn: toDbDate(row.occurredOn),
          dueDate: toDbDate(row.dueDate),
          amount: row.amount,
          balance: row.amount,
          title: row.title,
          sourceNumber: row.sourceNumber,
          importedAt: new Date(),
        },
      });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "manual_open_trade.carry",
        entity: "manual_open_trade",
        entityId: trade.id,
        after: trade,
      });
      trades.push(trade);
    }
    if (options.splitOpening && canSplit) {
      const lines = splitOpening(
        book.openingLines,
        [...book.trades, ...trades].map((row) => ({
          ...row,
          accountId: row.accountId!,
          partnerId: book.canonical.get(row.partnerId) ?? row.partnerId,
        })),
      );
      if (lines)
        await correctOpeningBalance(tx, lines, {
          actor: options.actor,
          entryId: book.opening.id,
          reason: "売掛金・買掛金の引き継ぎに合わせて取引先ごとに分ける",
        });
    }
    return trades;
  });
}

export function cancelCarriedTrade(db: Db, id: string, reason: string, options: ActorOptions) {
  const why = reason.trim();
  if (!why) throw new SettingsError("取消の理由を入力してください");
  return runInTransaction(db, async (tx) => {
    await lockCarriedPeriod(tx, "exclusive");
    const trade = await lockTrade(tx, id);
    if (trade.journalEntryId || trade.voidedAt)
      throw new SettingsError("有効な引き継ぎを選んでください");
    if (
      trade.balance !== trade.amount ||
      (await tx.manualOpenTradeSettlement.count({ where: { tradeId: id, reversalEntryId: null } }))
    )
      throw new SettingsError("登録した入出金があります。先に入出金を取り消してください");
    const updated = await tx.manualOpenTrade.update({
      where: { id },
      data: { voidedAt: new Date(), voidReason: why, balance: 0n },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "manual_open_trade.cancel_carry",
      entity: "manual_open_trade",
      entityId: id,
      before: trade,
      after: updated,
      reason: why,
    });
    return updated;
  });
}
