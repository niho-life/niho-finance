import { requireStatements, withdrawalPayments } from "./book-statements";
import { queueChatEvent } from "./chat";
import {
  buildPayablePaymentEntry,
  buildReceivablePaymentEntry,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import type { ManualOpenTradeDirection, Prisma } from "./prisma";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, toDbDate } from "./dates";
import { loadSimpleEntryContext, lockFiscalYearOn, voidJournalEntryWithOpenDate } from "./entries";
import { SettingsError } from "./errors";
import type {
  RecordedExpenseFilter,
  RecordedExpensePaymentMethod,
  RecordedExpenseRow,
} from "./expenses";
import { newId } from "./ids";
import { postJournalEntryInTransaction, type ActorOptions } from "./journal";
import { carriedTradeCutoff } from "./carried-cutoff";
import { tradeOrigin } from "./trade-origin";
import { runInTransaction, type Tx } from "./transaction";

export type { ManualOpenTradeDirection };

import { journalSummary } from "./trade-origin";
const tradeSummary = {
  journalEntry: {
    select: {
      ...journalSummary,
      _count: {
        select: {
          documentLinks: { where: { document: { status: { not: "voided" } } } },
        },
      },
    },
  },
  partner: { select: { name: true, nameKana: true } },
  cancelEntry: { select: journalSummary },
} satisfies Prisma.ManualOpenTradeInclude;

export type ManualOpenTradeSummary = Prisma.ManualOpenTradeGetPayload<{
  include: typeof tradeSummary;
}>;

/** Paid manual payables in the unified recorded-expense queue. */
export async function listRecordedManualTrades(
  db: Db,
  filter: RecordedExpenseFilter = {},
): Promise<RecordedExpenseRow[]> {
  const dateFilter = {
    ...(filter.from ? { gte: toDbDate(filter.from) } : {}),
    ...(filter.to ? { lte: toDbDate(filter.to) } : {}),
  };
  const entryDate = Object.keys(dateFilter).length > 0 ? { entryDate: dateFilter } : {};
  const [trades, wallets] = await Promise.all([
    db.manualOpenTrade.findMany({
      where: {
        direction: "payable",
        balance: 0n,
        cancelEntryId: null,
        voidedAt: null,
        journalEntry: { status: "posted", ...entryDate },
      },
      include: {
        partner: { select: { id: true, name: true } },
        journalEntry: {
          select: {
            id: true,
            no: true,
            status: true,
            entryDate: true,
            description: true,
            lines: {
              where: { side: "debit", account: { kind: "expense" } },
              select: { account: { select: { name: true } } },
            },
            documentLinks: {
              where: { document: { status: { not: "voided" } } },
              select: { id: true },
              take: 1,
            },
          },
        },
        settlements: {
          where: { reversalEntryId: null, journalEntry: { status: "posted" } },
          select: {
            journalEntry: {
              select: {
                lines: {
                  where: { side: "credit" },
                  select: {
                    accountId: true,
                    subAccountId: true,
                    account: { select: { isCashLike: true } },
                  },
                },
              },
            },
          },
        },
      },
    }),
    db.wallet.findMany({
      select: { name: true, kind: true, accountId: true, subAccountId: true },
    }),
  ]);
  const walletByCounterpart = new Map<string, (typeof wallets)[number]>(
    wallets.map((wallet) => [`${wallet.accountId}|${wallet.subAccountId ?? ""}`, wallet] as const),
  );
  const query = filter.query?.normalize("NFKC").trim().toLocaleLowerCase("ja") ?? "";
  return trades
    .map((trade): RecordedExpenseRow => {
      const usedWallets = new Map<string, (typeof wallets)[number]>();
      const methods = new Set<"cash" | "owner" | "company">();
      for (const settlement of trade.settlements) {
        for (const line of settlement.journalEntry.lines) {
          const key = `${line.accountId}|${line.subAccountId ?? ""}`;
          const wallet = walletByCounterpart.get(key);
          if (wallet) {
            usedWallets.set(key, wallet);
            methods.add(
              wallet.kind === "cash" ? "cash" : wallet.kind === "owner" ? "owner" : "company",
            );
          } else if (line.account.isCashLike) {
            methods.add("company");
          }
        }
      }
      const paymentMethod: RecordedExpensePaymentMethod =
        usedWallets.size > 1 || methods.size > 1 ? "mixed" : ([...methods][0] ?? "company");
      const counterpart = [...usedWallets.values()][0];
      const origin = tradeOrigin(trade);
      const entry = origin.entry;
      if (!entry) throw new SettingsError("経費の発生仕訳を確認してください");
      const accounts = [...new Set(entry.lines.map((line) => line.account.name))];
      return {
        id: trade.id,
        entryId: entry.id,
        entryNo: entry.no,
        spentOn: origin.date,
        partnerId: trade.partner.id,
        payee: trade.partner.name || "支払先なし",
        description: origin.title,
        accounts,
        amount: trade.amount,
        paymentMethod,
        walletName:
          paymentMethod === "mixed"
            ? "複数の支払元"
            : counterpart?.kind === "cash" || counterpart?.kind === "owner"
              ? null
              : (counterpart?.name ?? null),
        hasDocument: entry.documentLinks.length > 0,
      };
    })
    .filter((row) => !filter.partnerId || row.partnerId === filter.partnerId)
    .filter((row) => !filter.paymentMethod || row.paymentMethod === filter.paymentMethod)
    .filter((row) => !filter.withoutDocument || !row.hasDocument)
    .filter(
      (row) =>
        !query ||
        [row.payee, row.description, ...row.accounts].some((value) =>
          value.normalize("NFKC").toLocaleLowerCase("ja").includes(query),
        ),
    )
    .sort((a, b) =>
      a.spentOn === b.spentOn ? b.entryNo - a.entryNo : a.spentOn > b.spentOn ? -1 : 1,
    );
}

export async function listManualOpenTrades(
  db: Db,
  direction: ManualOpenTradeDirection,
  filter: {
    status?: "open" | "paid" | "late" | "cancelled" | "all";
    today?: CalendarDate;
    partnerId?: string | null;
    partnerIds?: string[];
    query?: string | null;
    limit?: number;
  } = {},
): Promise<ManualOpenTradeSummary[]> {
  const status = filter.status ?? "open";
  return db.manualOpenTrade.findMany({
    where: {
      direction,
      voidedAt: null,
      ...(status === "open" || status === "late"
        ? { cancelEntryId: null, voidedAt: null, balance: { gt: 0n } }
        : {}),
      ...(status === "paid" ? { cancelEntryId: null, voidedAt: null, balance: 0n } : {}),
      ...(status === "cancelled" ? { cancelEntryId: { not: null } } : {}),
      ...(status === "late" && filter.today ? { dueDate: { lt: toDbDate(filter.today) } } : {}),
      ...(filter.partnerId
        ? { partnerId: filter.partnerId }
        : filter.partnerIds
          ? { partnerId: { in: filter.partnerIds } }
          : {}),
      ...(filter.query
        ? {
            OR: [
              { partner: { name: { contains: filter.query, mode: "insensitive" } } },
              { title: { contains: filter.query, mode: "insensitive" } },
              { sourceNumber: { contains: filter.query, mode: "insensitive" } },
              { journalEntry: { description: { contains: filter.query, mode: "insensitive" } } },
            ],
          }
        : {}),
    },
    include: tradeSummary,
    orderBy: [{ dueDate: "asc" }, { id: "desc" }],
    ...(filter.limit !== undefined ? { take: filter.limit } : {}),
  });
}

/** Ordered balances for matching statement lines to outstanding manual trades. */
export function listPendingManualOpenTrades(db: Db, direction: ManualOpenTradeDirection) {
  return listManualOpenTrades(db, direction);
}

export async function getManualOpenTrade(db: Db, id: string) {
  const item = await db.manualOpenTrade.findUnique({
    where: { id },
    include: {
      ...tradeSummary,
      settlements: {
        orderBy: { id: "asc" },
        include: {
          journalEntry: {
            select: { ...journalSummary, depositAllocation: { select: { cancelledAt: true } } },
          },
          reversalEntry: { select: journalSummary },
        },
      },
    },
  });
  if (!item) return null;
  const groups = await withdrawalPayments(
    db,
    item.settlements.flatMap((row) =>
      row.statementLineId && row.journalEntry.depositAllocation && !row.reversalEntry
        ? [row.statementLineId]
        : [],
    ),
  );
  return {
    ...item,
    settlements: item.settlements.map((row) => ({
      ...row,
      withdrawalPayments: groups.get(row.statementLineId ?? ""),
    })),
  };
}

export type ManualOpenTradeDetail = NonNullable<Awaited<ReturnType<typeof getManualOpenTrade>>>;

export async function lockTrade(tx: Tx, tradeId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "manual_open_trade" WHERE "id" = ${tradeId} FOR UPDATE`;
  if (!rows.length) throw new SettingsError("取引が見つかりません。画面を読み込み直してください");
  return tx.manualOpenTrade.findUniqueOrThrow({
    where: { id: tradeId },
    include: tradeSummary,
  });
}

export interface ManualTradeSettlementInput {
  tradeId: string;
  walletId: string;
  paidOn: CalendarDate;
  /** The amount that entered or left the wallet. */
  amount: Money;
  /** A deduction from incoming funds, or a fee included in an outgoing payment. */
  fee?: Money;
  /** When supplied, the caller owns the statement row and its status within the same transaction. */
  statementLineId?: string;
  /** Used only by the reconciliation service after it has locked and checked this line. */
  allocateStatement?: true;
}

export async function postManualTradeSettlementInTransaction(
  tx: Tx,
  input: ManualTradeSettlementInput,
  options: ActorOptions,
) {
  const trade = await lockTrade(tx, input.tradeId);
  const origin = tradeOrigin(trade);
  if (!origin.active) throw new SettingsError("取り消した取引には入出金を登録できません");
  const incoming = trade.direction === "receivable";
  if (input.allocateStatement && !incoming && input.amount !== trade.balance)
    throw new SettingsError("支払の残額が変わりました。振込を確認してください");
  const fee = input.fee ?? 0n;
  const applied = incoming ? input.amount + fee : input.amount - fee;
  if (input.amount <= 0n || fee < 0n || applied <= 0n || applied > trade.balance) {
    throw new SettingsError("残額の範囲で入出金額と手数料を入力してください", { field: "amount" });
  }
  if (!origin.entry && input.paidOn <= (await carriedTradeCutoff(tx)).date)
    throw new SettingsError("入出金日は引き継ぎの基準日より後にしてください", { field: "paidOn" });
  if (input.paidOn < origin.date) {
    throw new SettingsError("入出金日は発生日以後にしてください", { field: "paidOn" });
  }
  if (input.statementLineId) {
    await tx.$queryRaw`SELECT id FROM wallet_transaction WHERE id = ${input.statementLineId} FOR UPDATE`;
    const line = await tx.walletTransaction.findUnique({
      where: { cancelledAt: null, id: input.statementLineId },
      select: { walletId: true, status: true, txnDate: true, amount: true },
    });
    const continuingAllocation =
      line?.status === "registered" &&
      incoming &&
      input.allocateStatement === true &&
      (await tx.depositAllocation.count({
        where: { statementId: input.statementLineId, cancelledAt: null },
      })) > 0;
    if (
      !line ||
      (line.status !== "pending" && !continuingAllocation) ||
      line.walletId !== input.walletId ||
      fromDbDate(line.txnDate) !== input.paidOn ||
      (incoming ? line.amount : -line.amount) < input.amount
    ) {
      throw new SettingsError("入出金明細の金額、日付、口座を確認してください");
    }
    const duplicate = await tx.manualOpenTradeSettlement.findFirst({
      where: { tradeId: trade.id, statementLineId: input.statementLineId, reversalEntryId: null },
      select: { id: true },
    });
    if (duplicate && !continuingAllocation)
      throw new SettingsError("この明細はこの取引に割り当て済みです");
  }

  const id = newId();
  const fiscalYear = await lockFiscalYearOn(tx, input.paidOn);
  const context = await loadSimpleEntryContext(tx, fiscalYear);
  const payment = {
    ...input,
    fee,
    partnerId: trade.partnerId,
    accountId: origin.accountId ?? undefined,
    segmentId: null,
    description: `${incoming ? "入金" : "支払"} ${origin.title}`,
  };
  const entry = incoming
    ? buildReceivablePaymentEntry(
        {
          ...payment,
          sourceKind: input.statementLineId ? "wallet_txn" : "manual",
          sourceId: input.statementLineId ?? id,
        },
        context,
      )
    : buildPayablePaymentEntry(
        {
          ...payment,
          walletTransactionId: input.statementLineId ?? null,
        },
        context,
      );
  const journalEntry = await postJournalEntryInTransaction(
    tx,
    { ...entry, fiscalYearId: fiscalYear.id },
    options,
  );
  const settlement = await tx.manualOpenTradeSettlement.create({
    data: {
      id,
      tradeId: trade.id,
      journalEntryId: journalEntry.id,
      amount: applied,
      statementLineId: input.statementLineId ?? null,
    },
  });
  if (incoming) await queueChatEvent(tx, "deposit", id);
  const balance = trade.balance - applied;
  await tx.manualOpenTrade.update({ where: { id: trade.id }, data: { balance } });
  await appendAuditLog(tx, {
    actor: options.actor,
    action: "manual_open_trade.settle",
    entity: "manual_open_trade",
    entityId: trade.id,
    before: { balance: trade.balance },
    after: { balance, settlement },
  });
  return { ...settlement, balance };
}

export function postManualTradeSettlement(
  db: Db,
  input: ManualTradeSettlementInput,
  options: ActorOptions,
) {
  return runInTransaction(db, (tx) => postManualTradeSettlementInTransaction(tx, input, options));
}

export async function cancelManualTradeSettlementInTransaction(
  tx: Tx,
  id: string,
  reason: string,
  options: ActorOptions & { statementLineId?: string },
) {
  const original = await tx.manualOpenTradeSettlement.findUnique({ where: { id } });
  if (!original) throw new SettingsError("入出金が見つかりません。画面を読み込み直してください");
  const trade = await lockTrade(tx, original.tradeId);
  const settlement = await tx.manualOpenTradeSettlement.findUniqueOrThrow({ where: { id } });
  if (settlement.reversalEntryId || trade.cancelEntryId || trade.voidedAt) {
    throw new SettingsError("この入出金は取り消し済みです");
  }
  if (settlement.statementLineId && settlement.statementLineId !== options.statementLineId) {
    throw new SettingsError("明細と結び付いた入出金です。明細の画面で未処理に戻してください");
  }
  const { reversal } = await voidJournalEntryWithOpenDate(
    tx,
    settlement.journalEntryId,
    { reason },
    {
      ...options,
      owner: "manual_open_trade",
    },
  );
  const updated = await tx.manualOpenTradeSettlement.update({
    where: { id },
    data: { reversalEntryId: reversal.id },
  });
  const balance = trade.balance + settlement.amount;
  await tx.manualOpenTrade.update({ where: { id: trade.id }, data: { balance } });
  await appendAuditLog(tx, {
    actor: options.actor,
    action: "manual_open_trade.cancel_settlement",
    entity: "manual_open_trade",
    entityId: trade.id,
    before: { balance: trade.balance, settlement },
    after: { balance, settlement: updated },
    reason,
  });
  return { ...updated, balance };
}

export function cancelManualTradeSettlement(
  db: Db,
  id: string,
  reason: string,
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    const settlement = await tx.manualOpenTradeSettlement.findUnique({
      where: { id },
      select: {
        journalEntryId: true,
        statementLineId: true,
        journalEntry: {
          select: { depositAllocation: { select: { statement: { select: { amount: true } } } } },
        },
      },
    });
    if (!settlement?.statementLineId)
      return cancelManualTradeSettlementInTransaction(tx, id, reason, options);
    const allocation = settlement.journalEntry.depositAllocation;
    if (!allocation || allocation.statement.amount >= 0n)
      throw new SettingsError("明細と結び付いた入出金です。明細の画面で未処理に戻してください");
    const targets = await requireStatements().lockOutgoingAllocations(
      tx,
      settlement.statementLineId,
      settlement.journalEntryId,
    );
    await requireStatements().cancelOutgoingAllocations(tx, targets, reason, options);
    const cancelled = await tx.manualOpenTradeSettlement.findUniqueOrThrow({
      where: { id },
      include: { trade: { select: { balance: true } } },
    });
    return { ...cancelled, balance: cancelled.trade.balance };
  });
}

export async function cancelManualOpenTrade(
  db: Db,
  id: string,
  reason: string,
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    const trade = await lockTrade(tx, id);
    if (!trade.journalEntryId) throw new SettingsError("引き継ぎの取消を選んでください");
    if (trade.cancelEntryId) throw new SettingsError("この取引は取り消し済みです");
    if (trade.balance !== trade.amount) {
      throw new SettingsError("登録した入出金があります。先に入出金を取り消してください");
    }
    const { reversal } = await voidJournalEntryWithOpenDate(
      tx,
      trade.journalEntryId,
      { reason },
      {
        ...options,
        owner: "manual_open_trade",
      },
    );
    const updated = await tx.manualOpenTrade.update({
      where: { id },
      data: { balance: 0n, cancelEntryId: reversal.id },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "manual_open_trade.cancel",
      entity: "manual_open_trade",
      entityId: id,
      before: trade,
      after: updated,
      reason,
    });
    return updated;
  });
}
