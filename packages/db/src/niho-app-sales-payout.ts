import { assertStatementDate } from "./imports";
import { getTaxCategory, type CalendarDate } from "@niho-finance/ledger";
import type { NihoAppSalesGroup, Prisma, WalletTransaction } from "./prisma";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { ActorOptions } from "./journal";
import {
  NIHO_APP_SALES_METHOD_LABELS,
  hasProvisionalNihoAppSales,
  nihoAppSalesCorrection,
  nihoAppSettlementFee,
} from "./niho-app-sales";
import { nihoAppSalesProjection } from "./niho-app-sales-statements";
import { toFiscalYearContext } from "./queries";
import { lockSettings, runInTransaction } from "./transaction";

export const NIHO_APP_SALES_FEE_CATEGORY = "niho_app_sales_fee";

async function payoutState(db: Db, group: NihoAppSalesGroup) {
  const clearing = await db.wallet.findUniqueOrThrow({ where: { id: group.walletId } });
  const projection = await nihoAppSalesProjection(db, group);
  const raw = projection.raw;
  if (raw.method === "cash") return null;

  const line = {
    side: "credit",
    accountId: clearing.accountId,
    subAccountId: clearing.subAccountId,
  } satisfies Prisma.JournalLineWhereInput;
  const rows = await db.walletTransaction.findMany({
    where: {
      wallet: { kind: "bank" },
      amount: { gt: 0 },
      OR: [
        { nihoAppSalesPayout: { groupId: group.id, releasedAt: null } },
        {
          status: "transfer",
          txnDate: { gte: group.from },
          journalEntry: { status: "posted", kind: "transfer", lines: { some: line } },
          OR: [{ nihoAppSalesPayout: null }, { nihoAppSalesPayout: { releasedAt: { not: null } } }],
        },
      ],
    },
    select: {
      id: true,
      amount: true,
      txnDate: true,
      status: true,
      descriptionRaw: true,
      wallet: { select: { name: true } },
      journalEntry: {
        select: { status: true, kind: true, lines: { where: line, select: { amount: true } } },
      },
      nihoAppSalesPayout: { select: { groupId: true, releasedAt: true } },
    },
    orderBy: [{ txnDate: "desc" }, { id: "asc" }],
  });
  const candidates = rows.flatMap((row) => {
    const journal = row.journalEntry;
    const valid =
      row.status === "transfer" &&
      journal?.kind === "transfer" &&
      journal.status === "posted" &&
      journal.lines.length === 1 &&
      journal.lines[0]?.amount === row.amount;
    const allocated =
      row.nihoAppSalesPayout?.groupId === group.id && row.nihoAppSalesPayout.releasedAt === null;
    if (!valid && !allocated) return [];
    return [
      {
        id: row.id,
        amount: row.amount,
        date: fromDbDate(row.txnDate),
        description: row.descriptionRaw,
        wallet: row.wallet.name,
        allocated,
        valid,
      },
    ];
  });
  const allocated = candidates.filter((row) => row.allocated);
  const valid = allocated.every((row) => row.valid);
  const details = raw.details.map((item) => ({ ...item, amount: BigInt(item.amount) }));
  const fee = nihoAppSettlementFee({
    method: raw.method,
    settlementComplete: group.payoutComplete && group.ready && valid,
    details,
    deposits: allocated,
  });
  const isProvisional = raw.method !== "paypay" && hasProvisionalNihoAppSales(details);
  const previous = group.feeId
    ? await db.walletTransaction.findUnique({
        where: { id: group.feeId },
        select: {
          id: true,
          amount: true,
          status: true,
          journalEntry: { select: { id: true, status: true } },
        },
      })
    : null;
  return {
    candidates,
    fee,
    isProvisional,
    previous,
    allocated,
    salesPending: !group.postedId || (projection.changed && projection.raw.effect !== "unchanged"),
    method: raw.method,
  };
}

export async function loadNihoAppSalesPayout(db: Db, group: NihoAppSalesGroup) {
  const state = await payoutState(db, group);
  if (!state) return null;
  const { candidates, fee, previous, isProvisional, salesPending } = state;
  return {
    complete: group.payoutComplete,
    candidates: candidates.map((row) => ({ ...row, amount: row.amount.toString() })),
    amount: fee?.toString() ?? null,
    isProvisional,
    salesPending,
    feePosted: previous?.journalEntry?.status === "posted",
    feeChanged: previous?.journalEntry?.status === "posted" && fee !== -previous.amount,
    feePending: previous?.status === "pending" && fee === -previous.amount,
    feeEntryId: previous?.journalEntry?.id ?? null,
  };
}

async function currentGroup(db: Db, id: string) {
  const group = await db.nihoAppSalesGroup.findFirst({
    where: { OR: [{ draftId: id }, { postedId: id }] },
  });
  if (!group || group.method === "cash") throw new SettingsError("この明細の精算を確認できません");
  return group;
}

export async function saveNihoAppSalesPayout(
  db: Db,
  id: string,
  transactionIds: readonly string[],
  complete: boolean,
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "nihoApp");
    const group = await currentGroup(tx, id);
    const previous = await tx.nihoAppSalesPayout.findMany({
      where: { groupId: group.id, releasedAt: null },
    });
    const ids = [
      ...new Set([...transactionIds, ...previous.map((payout) => payout.transactionId)]),
    ].sort();
    for (const transactionId of ids)
      await tx.$queryRaw`SELECT id FROM wallet_transaction WHERE id = ${transactionId} FOR UPDATE`;
    const state = await payoutState(tx, group);
    const choices = new Set(state?.candidates.filter((row) => row.valid).map((row) => row.id));
    if (
      transactionIds.some((id) => !choices.has(id)) ||
      (complete && transactionIds.length === 0)
    ) {
      throw new SettingsError("精算口座への振替を確認し、振込を選び直してください");
    }
    await tx.nihoAppSalesPayout.updateMany({
      where: { groupId: group.id, releasedAt: null, transactionId: { notIn: [...transactionIds] } },
      data: { releasedAt: new Date() },
    });
    for (const transactionId of new Set(transactionIds)) {
      await tx.nihoAppSalesPayout.upsert({
        where: { transactionId },
        create: { transactionId, groupId: group.id },
        update: { groupId: group.id, releasedAt: null },
      });
    }
    await tx.nihoAppSalesGroup.update({
      where: { id: group.id },
      data: { payoutComplete: complete },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "wallet_transaction.niho_app_payout",
      entity: "wallet_transaction",
      entityId: id,
      before: {
        complete: group.payoutComplete,
        transactions: previous.map((payout) => payout.transactionId),
      },
      after: { complete, transactions: transactionIds },
    });
    return loadNihoAppSalesPayout(tx, { ...group, payoutComplete: complete });
  });
}

export async function prepareNihoAppSalesFee(
  db: Db,
  id: string,
  expected: bigint,
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "nihoApp");
    const group = await currentGroup(tx, id);
    const state = await payoutState(tx, group);
    if (
      state?.fee !== expected ||
      state.salesPending ||
      state.previous?.journalEntry?.status === "posted"
    ) {
      throw new SettingsError("登録できる手数料候補が変わりました。精算を確認してください");
    }
    const latest = state.allocated
      .map((row) => row.date)
      .sort()
      .at(-1);
    if (!latest) throw new SettingsError("振込がありません");
    const years = (await tx.fiscalYear.findMany()).map(toFiscalYearContext);
    const date = nihoAppSalesCorrection({
      originalDate: latest,
      years,
      booked: [],
      current: [],
    })?.date;
    if (!date) throw new SettingsError("手数料を登録できる会計期間を確認してください");
    const feeId = group.feeId ?? newId();
    if (group.feeId)
      await tx.$queryRaw`SELECT id FROM wallet_transaction WHERE id = ${feeId} FOR UPDATE`;
    const current = await tx.walletTransaction.findUnique({ where: { id: feeId } });
    if (current?.journalEntryId) throw new SettingsError("元の手数料の仕訳を確認してください");
    const data = {
      amount: -expected,
      txnDate: toDbDate(date),
      walletId: group.walletId,
      category: NIHO_APP_SALES_FEE_CATEGORY,
      descriptionRaw: `${NIHO_APP_SALES_METHOD_LABELS[state.method]} 支払手数料（${fromDbDate(group.from).slice(0, 7)}）`,
      status: "pending",
      ignoredReason: null,
      settledAt: null,
    } as const;
    await assertStatementDate(tx, data.txnDate);
    await tx.walletTransaction.upsert({
      where: { id: feeId },
      update: data,
      create: { ...data, id: feeId, externalId: `niho_sales_fee:${feeId}` },
    });
    await tx.nihoAppSalesGroup.update({ where: { id: group.id }, data: { feeId } });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "wallet_transaction.niho_app_fee",
      entity: "wallet_transaction",
      entityId: feeId,
      after: { amount: -expected, date },
    });
    return feeId;
  });
}

export async function assertNihoAppSalesFee(
  db: Db,
  row: WalletTransaction,
  date: CalendarDate,
  line: { accountId: string; taxCategoryCode: string } | undefined,
) {
  const group = await db.nihoAppSalesGroup.findUnique({ where: { feeId: row.id } });
  const state = group ? await payoutState(db, group) : null;
  if (
    state?.fee !== -row.amount ||
    state.salesPending ||
    state.allocated.some((record) => record.date > date)
  ) {
    throw new SettingsError("精算内容が変わりました。売上集計で手数料の候補を確認してください");
  }
  const account =
    line &&
    (await db.account.findUnique({ where: { id: line.accountId }, select: { code: true } }));
  if (
    account?.code !== "5400" ||
    !line ||
    getTaxCategory(line.taxCategoryCode)?.direction === "sales"
  ) {
    throw new SettingsError("勘定科目に支払手数料を選び、証憑をもとに税区分を確認してください");
  }
}
