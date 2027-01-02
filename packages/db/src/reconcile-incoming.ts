import { payerDirectory, rememberPayerName, statementPayerName } from "./partner-payer-names";
import { carriedTradeCutoff } from "./carried-trades";
import { tradeOrigin } from "./trade-origin";
import { invoicePaymentStart, type CalendarDate } from "@niho-finance/ledger";
import { z } from "zod";
import type { Db } from "./audit";
import {
  getStatementDeposit,
  listStatementDeposits,
  type StatementDeposit,
  lockStatementDeposit,
  matchesDepositPartner,
  recordDepositAllocations,
} from "./statement-deposits";
import { lockFiscalYearOn } from "./entries";
import { fromDbDate, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import {
  assertInvoicePayable,
  balanceOf,
  cancelInvoicePayment,
  listReceivableInvoiceTargets,
  lockInvoice,
  postInvoicePaymentInTransaction,
  readPayments,
} from "./invoices";
import {
  cancelManualTradeSettlementInTransaction,
  getManualOpenTrade,
  listManualOpenTrades,
  postManualTradeSettlementInTransaction,
} from "./manual-trades";
import { cancelDepositAllocation } from "./statement-deposits";
import type { ActorOptions } from "./journal";
import { isCommitted, lockSettings, runInTransaction } from "./transaction";

const id = z.string().min(1).max(64);
const yen = z
  .string()
  .regex(/^\d{1,18}$/)
  .transform(BigInt);
export const reconciliationInput = z.object({
  expectedRemaining: yen,
  fee: yen,
  allocations: z
    .array(
      z.object({
        id,
        kind: z.enum(["invoice", "trade"]),
        expectedBalance: yen,
        applied: yen,
      }),
    )
    .min(1)
    .max(20),
});

async function depositChoices(db: Db, through: CalendarDate, today: CalendarDate) {
  const [invoices, manual, cutoff, directory] = await Promise.all([
    listReceivableInvoiceTargets(db, through, today),
    listManualOpenTrades(db, "receivable"),
    carriedTradeCutoff(db),
    payerDirectory(db),
  ]);
  return (deposit: StatementDeposit) =>
    [
      ...invoices
        .filter(
          (invoice) => invoicePaymentStart(invoice.issueDate, invoice.revenueDate) <= deposit.date,
        )
        .map((item) => ({
          ...item,
          title: item.title ?? item.number,
          applicationDate: deposit.date < item.revenueDate ? item.revenueDate : null,
          kind: "invoice" as const,
        })),
      ...manual
        .filter((item) => {
          const origin = tradeOrigin(item);
          return (
            origin.active &&
            origin.date <= deposit.date &&
            (origin.entry || (cutoff && cutoff.date < deposit.date))
          );
        })
        .map((item) => ({
          id: item.id,
          partnerId: item.partnerId,
          partnerName: item.partner.name,
          partnerKana: item.partner.nameKana,
          title: tradeOrigin(item).title,
          applicationDate: null,
          balance: item.balance,
          dueDate: fromDbDate(item.dueDate),
          kind: "trade" as const,
        })),
    ].map((item) => ({ ...item, payer: directory.get(item.partnerId) }));
}

function matchesChoice(
  deposit: StatementDeposit,
  choice: {
    partnerName: string;
    partnerKana: string | null;
    payer?: { names: string[] } | undefined;
  },
) {
  return (choice.payer?.names ?? [choice.partnerName, choice.partnerKana]).some(
    (name) => name !== null && matchesDepositPartner(deposit, name),
  );
}

export async function loadIncomingMatchIds(db: Db, ids: string[], today: CalendarDate) {
  const deposits = await listStatementDeposits(db, { ids });
  const latest = deposits[0];
  if (!latest) return [];
  const choices = await depositChoices(db, latest.date, today);
  return deposits
    .filter((deposit) => choices(deposit).some((choice) => matchesChoice(deposit, choice)))
    .map((deposit) => deposit.id);
}

export async function loadDepositReview(db: Db, statementId: string, today: CalendarDate) {
  const view = await getStatementDeposit(db, statementId);
  if (!view) return null;
  const { deposit, problem } = view;
  const choices = problem ? [] : (await depositChoices(db, deposit.date, today))(deposit);
  return {
    deposit,
    problem,
    choices: choices.map(({ payer, ...row }) => ({
      ...row,
      matchesPartner: matchesChoice(deposit, { ...row, payer }),
    })),
  };
}

/** Serializes the selected claims and their statement before re-evaluating any previewed amount. */
export async function reconcileIncomingDeposit(
  db: Db,
  statementId: string,
  input: unknown,
  options: ActorOptions,
) {
  const data = reconciliationInput.parse(input);
  const ids = data.allocations.map((row) => row.kind + ":" + row.id);
  const [first] = data.allocations;
  if (
    !first ||
    new Set(ids).size !== ids.length ||
    data.allocations.some((row) => row.applied <= 0n)
  ) {
    throw new SettingsError("取引ごとに1回、1円以上の配分額を指定してください");
  }
  if (data.fee >= first.applied) {
    throw new SettingsError("振込手数料は最初の配分額未満にしてください", { field: "fee" });
  }
  const applied = data.allocations.reduce((total, row) => total + row.applied, 0n);
  const bankAmount = applied - data.fee;
  if (bankAmount > data.expectedRemaining) {
    throw new SettingsError("配分する入金額が明細の未照合残額を超えています");
  }
  const result = await runInTransaction(db, async (tx) => {
    // Before any row: carried trades take partners, then the fiscal year this posts to.
    await lockSettings(tx, "partners");
    type Invoice = Awaited<ReturnType<typeof lockInvoice>>;
    type Trade = NonNullable<Awaited<ReturnType<typeof getManualOpenTrade>>>;
    const locked = new Map<
      string,
      { kind: "invoice"; row: Invoice } | { kind: "trade"; row: Trade }
    >();
    const sorted = [...data.allocations].sort((a, b) =>
      (a.kind + ":" + a.id).localeCompare(b.kind + ":" + b.id, "en"),
    );
    for (const entry of sorted) {
      if (entry.kind === "invoice") {
        const invoice = await lockInvoice(tx, entry.id);
        await assertInvoicePayable(tx, invoice);
        locked.set("invoice:" + entry.id, { kind: "invoice", row: invoice });
      } else {
        await tx.$queryRaw`SELECT "id" FROM "manual_open_trade" WHERE "id" = ${entry.id} FOR UPDATE`;
        const trade = await getManualOpenTrade(tx, entry.id);
        if (
          !trade ||
          trade.direction !== "receivable" ||
          trade.cancelEntryId ||
          !tradeOrigin(trade).active
        ) {
          throw new SettingsError("配分できる入金予定が見つかりません");
        }
        locked.set("trade:" + entry.id, { kind: "trade", row: trade });
      }
    }
    if (new Set([...locked.values()].map(({ row }) => row.partnerId)).size !== 1) {
      throw new SettingsError("同じ取引先の入金予定を選んでください");
    }
    const deposit = await lockStatementDeposit(tx, statementId, data.expectedRemaining);
    const postingDates = [...locked.values()].flatMap((entry) =>
      entry.kind === "invoice" &&
      entry.row.revenueDate &&
      entry.row.revenueDate > toDbDate(deposit.date)
        ? [fromDbDate(entry.row.revenueDate)]
        : [],
    );
    if (postingDates.length) {
      for (const date of [...new Set([deposit.date, ...postingDates])].sort())
        await lockFiscalYearOn(tx, date);
    }
    const posted = [];
    for (const [index, allocation] of data.allocations.entries()) {
      const entry = locked.get(allocation.kind + ":" + allocation.id)!;
      const balance = entry.kind === "invoice" ? balanceOf(entry.row) : entry.row.balance;
      if (
        balance === null ||
        balance !== allocation.expectedBalance ||
        balance < allocation.applied
      ) {
        throw new SettingsError("取引の未入金額が変わりました。配分する金額を見直してください");
      }
      const fee = index === 0 ? data.fee : 0n;
      const amount = allocation.applied - fee;
      const { journalEntryId } =
        entry.kind === "invoice"
          ? await postInvoicePaymentInTransaction(
              tx,
              entry.row,
              {
                paidOn: deposit.date,
                walletId: deposit.walletId,
                amount,
                fee,
                statementLineId: statementId,
              },
              options,
            )
          : await postManualTradeSettlementInTransaction(
              tx,
              {
                tradeId: entry.row.id,
                paidOn: deposit.date,
                walletId: deposit.walletId,
                amount,
                fee,
                statementLineId: statementId,
                allocateStatement: true,
              },
              options,
            );
      posted.push({ journalEntryId, amount, fee });
    }
    const groupId = newId();
    await recordDepositAllocations(tx, statementId, groupId, posted, options);
    const remembered = await rememberPayerName(
      tx,
      locked.get(ids[0]!)!.row.partnerId,
      statementPayerName(deposit),
      options.actor,
    );
    return { groupId, remaining: deposit.remaining - bankAmount, remembered };
  });
  if (isCommitted(db)) {
    const { syncInvoiceCardLink } = await import("./invoice-card-links");
    for (const row of data.allocations) {
      if (row.kind === "invoice") await syncInvoiceCardLink(db, row.id, options).catch(() => false);
    }
  }
  return result;
}

const cancelInput = z.object({ journalEntryId: id, reason: z.string().trim().min(1).max(300) });

/** Uses the payment's normal reversal path and the same locks as an incoming allocation. */
export async function cancelIncomingDeposit(
  db: Db,
  statementId: string,
  input: unknown,
  options: ActorOptions,
) {
  const { journalEntryId, reason } = cancelInput.parse(input);
  const allocation = await db.depositAllocation.findUnique({
    where: { journalEntryId },
    include: {
      statement: { select: { amount: true } },
      journal: { select: { sourceKind: true, sourceId: true } },
    },
  });
  if (
    !allocation ||
    allocation.statement.amount <= 0n ||
    allocation.statementId !== statementId ||
    allocation.cancelledAt
  ) {
    throw new SettingsError("この照合は見つからないか取消済みです");
  }
  const source = allocation.journal.sourceId;
  if (allocation.journal.sourceKind === "invoice" && source) {
    const invoice = await db.invoice.findUnique({
      where: { id: source },
      select: { payments: true },
    });
    const payment =
      invoice &&
      readPayments(invoice.payments).find(
        (row) => !row.kind && row.journalEntryId === journalEntryId,
      );
    if (!payment) throw new SettingsError("元の入金記録が見つかりません");
    await cancelInvoicePayment(db, source, { paymentId: payment.id, reason }, options);
    return;
  }
  await runInTransaction(db, async (tx) => {
    const settlement = await tx.manualOpenTradeSettlement.findUnique({ where: { journalEntryId } });
    if (!settlement || settlement.statementLineId !== statementId) {
      throw new SettingsError("元の入金記録が見つかりません");
    }
    await tx.$queryRaw`SELECT "id" FROM "manual_open_trade" WHERE "id" = ${settlement.tradeId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "wallet_transaction" WHERE "id" = ${statementId} FOR UPDATE`;
    await cancelManualTradeSettlementInTransaction(tx, settlement.id, reason, {
      ...options,
      statementLineId: statementId,
    });
    await cancelDepositAllocation(tx, journalEntryId, options);
  });
}
