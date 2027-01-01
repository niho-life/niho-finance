import { normalizePayerName, statementPayerText } from "./partner-payer-names";
import { type CalendarDate, type Money } from "@niho-finance/ledger";
import { type Prisma } from "./prisma";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import type { ActorOptions } from "./journal";
import { settleWalletTransactionWithEntry } from "./statement-settlement";
import type { Tx } from "./transaction";

const activeAllocations = { cancelledAt: null } as const;

export function sumAllocated(rows: readonly { amount: Money }[]): Money {
  return rows.reduce((total, row) => total + row.amount, 0n);
}

const depositSelect = {
  id: true,
  walletId: true,
  txnDate: true,
  amount: true,
  descriptionRaw: true,
  counterpartyRaw: true,
  status: true,
  wallet: { select: { name: true, isActive: true, account: { select: { kind: true } } } },
  depositAllocations: {
    where: activeAllocations,
    select: { amount: true },
  },
} satisfies Prisma.WalletTransactionSelect;

type DepositRow = Prisma.WalletTransactionGetPayload<{ select: typeof depositSelect }>;

function toDeposit(row: DepositRow) {
  return {
    id: row.id,
    walletId: row.walletId,
    walletName: row.wallet.name,
    date: fromDbDate(row.txnDate),
    description: row.descriptionRaw,
    counterparty: row.counterpartyRaw,
    amount: row.amount,
    remaining: row.amount - sumAllocated(row.depositAllocations),
  };
}

export type StatementDeposit = ReturnType<typeof toDeposit>;

function depositProblem(row: DepositRow, deposit: StatementDeposit) {
  if (row.amount <= 0n) return "入金の明細を選んでください";
  if (!row.wallet.isActive || row.wallet.account.kind !== "asset") {
    return "有効な資産口座の入金明細を選んでください";
  }
  if (row.status === "registered" && row.depositAllocations.length > 0) {
    return deposit.remaining > 0n ? null : "この入金明細はすべて照合済みです";
  }
  return row.status === "pending" ? null : "この明細は処理済みです";
}

export async function getStatementDeposit(db: Db, id: string) {
  const row = await db.walletTransaction.findUnique({
    where: { cancelledAt: null, id },
    select: depositSelect,
  });
  if (!row) return null;
  const deposit = toDeposit(row);
  return { deposit, problem: depositProblem(row, deposit) };
}

/** The transaction owner locks claim rows first, then their shared statement. */
export async function lockStatementDeposit(tx: Tx, id: string, expectedRemaining: Money) {
  await tx.$queryRaw`SELECT "id" FROM "wallet_transaction" WHERE "id" = ${id} FOR UPDATE`;
  const view = await getStatementDeposit(tx, id);
  if (!view) throw new SettingsError("入金明細が見つかりません");
  if (view.problem) throw new SettingsError(view.problem);
  if (view.deposit.remaining !== expectedRemaining) {
    throw new SettingsError("明細の未照合残額が変わりました。取引を見直してください");
  }
  return view.deposit;
}

export async function listStatementDeposits(
  db: Db,
  options: {
    partnerNames?: readonly string[] | undefined;
    from?: CalendarDate | undefined;
    partialOnly?: boolean | undefined;
    ids?: string[];
  },
) {
  const previous = {
    status: "registered",
    depositAllocations: { some: activeAllocations },
  } as const;
  const where: Prisma.WalletTransactionWhereInput = {
    cancelledAt: null,
    ...(options.ids ? { id: { in: options.ids } } : {}),
    amount: { gt: 0n },
    wallet: { isActive: true, account: { kind: "asset" } },
    OR: options.partialOnly ? [previous] : [{ status: "pending" }, previous],
    ...(options.from ? { txnDate: { gte: toDbDate(options.from) } } : {}),
  };
  const rows = await db.walletTransaction.findMany({
    where,
    orderBy: [{ txnDate: "desc" }, { id: "desc" }],
    select: depositSelect,
  });
  const open = rows.map((row) => toDeposit(row)).filter((row) => row.remaining > 0n);
  const names = options.partnerNames;
  return names?.length
    ? open.filter((row) => names.some((name) => matchesDepositPartner(row, name)))
    : open;
}

/** Only explicit counterparty identity, or an exact name in the importer's description. */
export function matchesDepositPartner(
  deposit: Pick<StatementDeposit, "counterparty" | "description">,
  partnerName: string,
) {
  const normalized = normalizePayerName;
  const partner = normalized(partnerName);
  if (!partner) return false;
  const description = deposit.description
    .normalize("NFKC")
    .replace(/^(振込入金|振込|入金)[：:\s]+/, "");
  return (
    normalized(statementPayerText(deposit) ?? "") === partner || normalized(description) === partner
  );
}

export interface PostedDepositAllocation {
  journalEntryId: string;
  amount: Money;
  fee: Money;
}

export async function recordDepositAllocations(
  tx: Tx,
  statementId: string,
  groupId: string,
  posted: readonly PostedDepositAllocation[],
  options: ActorOptions,
) {
  const [first] = posted;
  if (!first) throw new SettingsError("配分先を選択してください");
  await tx.depositAllocation.createMany({
    data: posted.map((row) => ({ ...row, statementId, groupId })),
  });
  const line = await tx.walletTransaction.findUniqueOrThrow({
    where: { cancelledAt: null, id: statementId },
    select: { status: true, amount: true },
  });
  if (line.status === "pending") {
    await settleWalletTransactionWithEntry(tx, statementId, first.journalEntryId, options);
  }
  await appendAuditLog(tx, {
    actor: options.actor,
    action:
      line.amount < 0n
        ? "wallet_transaction.allocate_withdrawal"
        : "wallet_transaction.allocate_deposit",
    entity: "wallet_transaction",
    entityId: statementId,
    after: { groupId, posted },
  });
}

/** When a deposit is reversed, reopen only its allocated part. Caller holds its statement lock. */
export async function cancelDepositAllocation(
  tx: Tx,
  journalEntryId: string,
  options: ActorOptions,
) {
  const allocation = await tx.depositAllocation.findUnique({ where: { journalEntryId } });
  if (!allocation || allocation.cancelledAt) return false;
  const statementId = allocation.statementId;
  if (await tx.walletTransaction.count({ where: { id: statementId, amount: { lt: 0n } } }))
    throw new SettingsError("出金はまとめて取り消してください");
  await tx.depositAllocation.update({
    where: { journalEntryId },
    data: { cancelledAt: new Date() },
  });
  const next = await tx.depositAllocation.findFirst({
    where: { statementId, ...activeAllocations },
    orderBy: [{ createdAt: "asc" }, { journalEntryId: "asc" }],
    select: { journalEntryId: true },
  });
  const line = await tx.walletTransaction.findUniqueOrThrow({
    where: { cancelledAt: null, id: statementId },
    select: { status: true, journalEntryId: true, amount: true },
  });
  await tx.walletTransaction.update({
    where: { id: statementId },
    data: next
      ? { journalEntryId: next.journalEntryId }
      : { status: "pending", journalEntryId: null, settledAt: null },
  });
  await appendAuditLog(tx, {
    actor: options.actor,
    action: "wallet_transaction.cancel_deposit_allocation",
    entity: "wallet_transaction",
    entityId: statementId,
    before: line,
    after: {
      journalEntryId: next?.journalEntryId ?? null,
      cancelledJournalEntryId: journalEntryId,
    },
  });
  return true;
}

export async function getDepositAllocationResult(db: Db, statementId: string, groupId?: string) {
  const [view, rows] = await Promise.all([
    getStatementDeposit(db, statementId),
    db.depositAllocation.findMany({
      where: { statementId, ...(groupId ? { groupId } : {}), ...activeAllocations },
      orderBy: [{ createdAt: "asc" }, { journalEntryId: "asc" }],
      select: {
        journalEntryId: true,
        amount: true,
        fee: true,
        journal: {
          select: {
            id: true,
            description: true,
            sourceKind: true,
            sourceId: true,
            manualTradeSettlement: { select: { trade: { select: { balance: true } } } },
          },
        },
      },
    }),
  ]);
  if (!view || view.deposit.amount <= 0n || !rows.length) return null;
  const invoiceIds = rows.flatMap(({ journal }) =>
    journal.sourceKind === "invoice" && journal.sourceId ? [journal.sourceId] : [],
  );
  const invoices = invoiceIds.length
    ? await db.invoice.findMany({
        where: { id: { in: invoiceIds } },
        select: { id: true, status: true },
      })
    : [];
  const statusByInvoice = new Map(invoices.map(({ id, status }) => [id, status]));
  return {
    deposit: view.deposit,
    rows: rows.map((row) => ({
      ...row,
      paid: row.journal.manualTradeSettlement
        ? row.journal.manualTradeSettlement.trade.balance === 0n
        : statusByInvoice.get(row.journal.sourceId ?? "") === "paid",
    })),
  };
}

export type WithdrawalPayment = { no: number; partner: string; amount: string };

async function outgoingAllocations(db: Db, statementIds: string[]) {
  return db.depositAllocation.findMany({
    where: {
      statementId: { in: statementIds },
      cancelledAt: null,
      statement: { amount: { lt: 0n } },
    },
    orderBy: { journalEntryId: "asc" },
    select: {
      statementId: true,
      journalEntryId: true,
      amount: true,
      journal: {
        select: {
          no: true,
          manualTradeSettlement: {
            select: {
              id: true,
              tradeId: true,
              trade: { select: { partner: { select: { name: true } } } },
            },
          },
          documentLinks: { select: { documentId: true } },
          lines: {
            where: { partnerId: { not: null } },
            select: { partner: { select: { name: true } } },
            take: 1,
          },
        },
      },
    },
  });
}

type OutgoingAllocation = Awaited<ReturnType<typeof outgoingAllocations>>[number];

export async function withdrawalPayments(db: Db, ids: string[]) {
  const groups = new Map<string, WithdrawalPayment[]>();
  if (!ids.length) return groups;
  for (const row of await outgoingAllocations(db, ids)) {
    const group = groups.get(row.statementId) ?? [];
    group.push({
      no: row.journal.no,
      partner:
        row.journal.manualTradeSettlement?.trade.partner.name ??
        row.journal.lines[0]?.partner?.name ??
        "—",
      amount: String(row.amount),
    });
    groups.set(row.statementId, group);
  }
  return groups;
}

export async function lockOutgoingAllocations(tx: Tx, statementId: string, entryId?: string) {
  const targets = await outgoingAllocations(tx, [statementId]);
  const changed = new SettingsError("振込の照合が変わりました。画面を読み込み直してください");
  if (!targets.length || (entryId && !targets.some((row) => row.journalEntryId === entryId)))
    throw changed;
  const { lockSources } = await import("./transfer-batches");
  const sources = (rows: OutgoingAllocation[]) =>
    rows
      .flatMap(({ journal }) =>
        journal.manualTradeSettlement
          ? ["manual:" + journal.manualTradeSettlement.tradeId]
          : journal.documentLinks.map((link) => "payable:" + link.documentId),
      )
      .sort();
  const refs = sources(targets);
  await lockSources(tx, new Set(refs));
  await tx.$queryRaw`SELECT id FROM wallet_transaction WHERE id = ${statementId} FOR UPDATE`;
  const current = await outgoingAllocations(tx, [statementId]);
  const line = await tx.walletTransaction.findUnique({
    where: { id: statementId, cancelledAt: null },
    select: { status: true, journalEntryId: true },
  });
  const currentRefs = sources(current);
  if (
    line?.status !== "registered" ||
    !current.some((row) => row.journalEntryId === line.journalEntryId) ||
    current.length !== targets.length ||
    current.some((row, index) => row.journalEntryId !== targets[index]!.journalEntryId) ||
    currentRefs.length !== refs.length ||
    currentRefs.some((ref, index) => ref !== refs[index])
  )
    throw changed;
  return current;
}

export async function cancelOutgoingAllocations(
  tx: Tx,
  targets: OutgoingAllocation[],
  reason: string,
  options: ActorOptions,
) {
  const reversals = new Map<
    string,
    { id: string; no: number; entryDate: ReturnType<typeof fromDbDate> }
  >();
  for (const allocation of targets) {
    const { journalEntryId } = allocation;
    const manual = allocation.journal.manualTradeSettlement;
    let reversal;
    if (manual) {
      const { cancelManualTradeSettlementInTransaction } = await import("./manual-trades");
      const cancelled = await cancelManualTradeSettlementInTransaction(tx, manual.id, reason, {
        ...options,
        statementLineId: allocation.statementId,
      });
      const entry = await tx.journalEntry.findUniqueOrThrow({
        where: { id: cancelled.reversalEntryId! },
      });
      reversal = { id: entry.id, no: entry.no, entryDate: fromDbDate(entry.entryDate) };
    } else {
      const { voidJournalEntryWithOpenDate } = await import("./entries");
      const result = await voidJournalEntryWithOpenDate(
        tx,
        journalEntryId,
        { reason },
        { ...options, owner: "outgoing_allocation" },
      );
      reversal = {
        id: result.reversal.id,
        no: result.reversal.no,
        entryDate: result.reversal.entryDate,
      };
    }
    reversals.set(journalEntryId, reversal);
  }
  const statementId = targets[0]!.statementId;
  const line = await tx.walletTransaction.findUniqueOrThrow({
    where: { id: statementId },
    select: { status: true, journalEntryId: true, amount: true },
  });
  await tx.walletTransaction.update({
    where: { id: statementId },
    data: { status: "pending", journalEntryId: null, settledAt: null },
  });
  await tx.depositAllocation.updateMany({
    where: { statementId, ...activeAllocations },
    data: { cancelledAt: new Date() },
  });
  for (const { journalEntryId } of targets) {
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "wallet_transaction.cancel_withdrawal_allocation",
      entity: "wallet_transaction",
      entityId: statementId,
      before: line,
      after: { journalEntryId: null, cancelledJournalEntryId: journalEntryId },
      reason,
    });
  }
  return reversals;
}
