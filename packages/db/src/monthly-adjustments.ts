import {
  DEPRECIATION_EXPENSE_CODE,
  monthlyDepreciation,
  monthlyInventorySourceId,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import type { Db } from "./audit";
import { getMonthlyCloseAvailability, lockFiscalYears, voidEntryInYearEnd } from "./closing";
import { fromDbDate, todayInJapan, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { type ActorOptions, voidJournalEntryInTransaction } from "./journal";
import type { FiscalYear } from "./prisma";
import {
  inventoryEntrySchema,
  yearEndVoidSchema,
  type InventoryEntryInput,
} from "./schemas/closing";
import { runInTransaction, type Tx } from "./transaction";
import { resolveUserAccess, roleAtLeast } from "./users";
import {
  lockClosingYear,
  loadDepreciationRows,
  loadInventory,
  postAssetDepreciation,
  registerInventory,
} from "./year-end";

import { z } from "zod";
import {
  loadExpenseSchedules,
  postExpenseAllocations,
  voidExpenseAllocations,
  lockRefundTrades,
} from "./expense-schedules";

type Adjustment = "depreciation" | "inventory" | "prepaid";

async function target(db: Db, month: string, today: CalendarDate, write = false, prepaid = false) {
  const availability = await getMonthlyCloseAvailability(db, month, today);
  if (availability.state !== "available") return null;
  const year = await db.fiscalYear.findUniqueOrThrow({
    where: { id: availability.fiscalYearId },
    include: { company: { select: { monthlyAdjustmentsEnabled: true } } },
  });
  const date = availability.target;
  const finalMonth = month === fromDbDate(year.endDate).slice(0, 7);
  if (finalMonth && write && !prepaid) return null;
  const enabled = year.company.monthlyAdjustmentsEnabled && !finalMonth;
  if (!enabled && !write) {
    const saved = await db.journalEntry.findFirst({
      where: {
        fiscalYearId: year.id,
        kind: "normal",
        status: "posted",
        entryDate: toDbDate(date),
        OR: [
          {
            sourceKind: "fixed_asset",
            lines: { some: { account: { code: DEPRECIATION_EXPENSE_CODE } } },
          },
          { sourceKind: "year_end", sourceId: monthlyInventorySourceId(year.id, month, false) },
        ],
      },
      select: { id: true },
    });
    if (
      (finalMonth || !saved) &&
      !(await db.expenseSchedule.count({
        where: {
          paymentLine: { journalEntry: { status: "posted", entryDate: { lte: toDbDate(date) } } },
        },
      }))
    )
      return null;
  }
  return { year, date, enabled, finalMonth };
}

async function requireAccountant(tx: Tx, options: ActorOptions) {
  const access = await resolveUserAccess(tx, options.actor);
  if (
    access.state === "unregistered" ||
    (access.state === "registered" &&
      (access.payrollOnly || !roleAtLeast(access.user.role, "accountant")))
  )
    throw new SettingsError("経理以上の権限が必要です");
}

async function lockTarget(
  tx: Tx,
  month: string,
  options: ActorOptions,
  operation: "adjustment" | "void" | "prepaid" | "voidPrepaid",
) {
  await requireAccountant(tx, options);
  const today = todayInJapan();
  const before = await getMonthlyCloseAvailability(tx, month, today);
  if (before.state !== "available") throw new SettingsError("登録できる月を選んでください");
  const lockedTrades =
    operation === "voidPrepaid" ? await lockRefundTrades(tx, before.target) : new Set<string>();
  await lockFiscalYears(tx, [before.fiscalYearId]);
  const current = await target(
    tx,
    month,
    today,
    true,
    operation === "prepaid" || operation === "voidPrepaid",
  );
  if (!current || current.year.id !== before.fiscalYearId)
    throw new SettingsError("登録できる月を選んでください");
  if (operation === "adjustment" && !current.enabled)
    throw new SettingsError("月次の決算整理をオンにしてください");
  return { ...current, lockedTrades };
}

async function depreciation(db: Db, year: FiscalYear, date: CalendarDate) {
  const rows = await loadDepreciationRows(db, year);
  const posted: string[] = [];
  let cancelReason: string | null = null;
  let hasYearEnd = false;
  let total = 0n;
  let later = false;
  const proposals = [];
  for (const row of rows) {
    const entries = row.period.entries;
    const same = entries.find((entry) => entry.entryDate === date);
    if (same) {
      posted.push(same.id);
      if (row.entries.length) hasYearEnd = true;
      if (row.disposedOn && row.disposedOn >= date)
        cancelReason = `${row.name} の除却・売却を先に取り消してください`;
      total += same.amount ?? 0n;
    }
    if (entries.some((entry) => entry.entryDate > date && entry.entryDate !== row.period.endDate))
      later = true;
    const last = entries.reduce<CalendarDate | null>(
      (latest, entry) =>
        entry.entryDate < date && (!latest || entry.entryDate > latest) ? entry.entryDate : latest,
      null,
    );
    const proposal = monthlyDepreciation(row.period, row, date, row.monthlyPosted, last);
    if (proposal.amount > 0n) proposals.push({ row, ...proposal });
  }
  if (hasYearEnd) cancelReason = "決算整理の減価償却を先に取り消してください";
  return { posted, total, later, cancelReason, proposals: posted.length || later ? [] : proposals };
}

async function inventoryGroup(db: Db, year: FiscalYear, month: string) {
  return db.journalEntry.findMany({
    where: {
      fiscalYearId: year.id,
      kind: "normal",
      status: "posted",
      sourceKind: "year_end",
      sourceId: {
        in: [
          monthlyInventorySourceId(year.id, month, false),
          monthlyInventorySourceId(year.id, month, true),
        ],
      },
    },
    select: {
      id: true,
      sourceId: true,
      lines: { where: { side: "credit", account: { code: "5020" } }, select: { amount: true } },
    },
    orderBy: { no: "asc" },
  });
}

export async function loadMonthlyAdjustments(db: Db, month: string, today = todayInJapan()) {
  const current = await target(db, month, today);
  if (!current) return null;
  const { year, date, enabled, finalMonth } = current;
  const [assets, inventory, group, prepaid] = await Promise.all([
    finalMonth ? null : depreciation(db, year, date),
    finalMonth ? null : loadInventory(db, year),
    finalMonth ? [] : inventoryGroup(db, year, month),
    loadExpenseSchedules(db, date),
  ]);
  const rows =
    enabled && assets
      ? assets.proposals.map(({ row, amount, cumulative, months }) => ({
          assetId: row.assetId,
          name: row.name,
          disposalReason: row.disposalReason,
          annual: row.amount,
          amount,
          cumulative,
          months,
        }))
      : [];
  const ending =
    group.find(
      (entry) =>
        entry.sourceId === monthlyInventorySourceId(year.id, month, false) && entry.lines.length,
    )?.lines[0]?.amount ?? 0n;
  const stock =
    inventory && (enabled || group.length)
      ? {
          opening: inventory.opening,
          ending: group.length ? ending : null,
        }
      : null;
  return {
    enabled,
    date,
    fiscalYearId: year.id,
    depreciation: {
      rows,
      posted: !!assets?.posted.length,
      count: assets?.posted.length ?? 0,
      later: !!assets?.later,
      cancelReason: assets?.cancelReason ?? null,
      total: (assets?.total ?? 0n) + rows.reduce((sum, row) => sum + row.amount, 0n),
    },
    inventory: stock,
    prepaid,
    pending:
      Number(rows.length > 0) +
      Number(stock?.ending === null) +
      Number(!!prepaid?.proposals.length),
  };
}

export function postMonthlyDepreciation(
  db: Db,
  month: string,
  options: ActorOptions,
  confirmed?: readonly { assetId: string; amount: Money }[],
) {
  return runInTransaction(db, async (tx) => {
    const { year, date } = await lockTarget(tx, month, options, "adjustment");
    await tx.$queryRaw`SELECT "id" FROM "fixed_asset" WHERE "voided_at" IS NULL AND "acquisition_date" <= ${year.endDate} ORDER BY "id" FOR UPDATE`;
    const { posted, later, proposals } = await depreciation(tx, year, date);
    if (posted.length) throw new SettingsError("登録済みです");
    if (later) throw new SettingsError("後の月の償却を先に取り消してください");
    if (!proposals.length) throw new SettingsError("登録するものはありません");
    if (
      confirmed &&
      (confirmed.length !== proposals.length ||
        proposals.some(
          ({ row, amount }) =>
            !confirmed.some((item) => item.assetId === row.assetId && item.amount === amount),
        ))
    ) {
      throw new SettingsError("償却額が変わりました。画面を読み込み直してください");
    }
    return postAssetDepreciation(
      tx,
      year,
      proposals.map(({ row, amount }) => ({ ...row, remaining: amount })),
      options,
      date,
    );
  });
}

export async function postMonthlyInventory(
  db: Db,
  month: string,
  input: InventoryEntryInput,
  options: ActorOptions,
) {
  const data = inventoryEntrySchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const { year, date } = await lockTarget(tx, month, options, "adjustment");
    if ((await inventoryGroup(tx, year, month)).length) throw new SettingsError("登録済みです");
    const inventory = await loadInventory(tx, year);
    if (!inventory) throw new SettingsError("棚卸の対象となる取引がありません");
    return registerInventory(tx, year, inventory, data, options, date);
  });
}

export async function voidMonthlyAdjustment(
  db: Db,
  month: string,
  kind: Adjustment,
  reason: string,
  options: ActorOptions,
) {
  const data = yearEndVoidSchema.parse({ reason });
  return runInTransaction(db, async (tx) => {
    const { year, date, lockedTrades } = await lockTarget(
      tx,
      month,
      options,
      kind === "prepaid" ? "voidPrepaid" : "void",
    );
    let ids: string[];
    if (kind === "depreciation") {
      await tx.$queryRaw`SELECT id FROM fixed_asset WHERE voided_at IS NULL AND acquisition_date <= ${year.endDate} ORDER BY id FOR UPDATE`;
      const assets = await depreciation(tx, year, date);
      if (assets.cancelReason) throw new SettingsError(assets.cancelReason);
      if (assets.later) throw new SettingsError("後の月の償却を先に取り消してください");
      ids = assets.posted;
    } else if (kind === "prepaid") {
      return voidExpenseAllocations(tx, date, data.reason, options, lockedTrades);
    } else if (kind === "inventory") {
      ids = (await inventoryGroup(tx, year, month)).map((entry) => entry.id);
    } else throw new SettingsError("月次の決算整理の種類を確認してください");
    if (!ids.length) throw new SettingsError("登録済みの仕訳がありません");
    for (const id of ids) {
      await voidJournalEntryInTransaction(tx, id, {
        ...options,
        reason: data.reason,
        monthlyAdjustment: true,
      });
    }
  });
}

type Confirmed = { scheduleId: string; amount: Money; move?: Money | undefined }[];

export async function postMonthlyExpenses(
  db: Db,
  month: string,
  options: ActorOptions,
  confirmed?: Confirmed,
) {
  return runInTransaction(db, async (tx) => {
    const { year, date } = await lockTarget(tx, month, options, "prepaid");
    return postExpenseAllocations(tx, year, date, options, confirmed);
  });
}

const cancellation = z.object({
  scheduleId: z.string().min(1),
  kind: z.enum(["refund", "expense"]),
  partnerId: z.string().min(1).optional(),
});
export async function cancelExpenseSchedule(
  db: Db,
  month: string,
  input: z.input<typeof cancellation>,
  options: ActorOptions,
  yearId?: string,
) {
  const data = cancellation.parse(input);
  return runInTransaction(db, async (tx) => {
    if (yearId) {
      await requireAccountant(tx, options);
      const year = await lockClosingYear(tx, yearId);
      const date = fromDbDate(year.endDate);
      if (date.slice(0, 7) !== month) throw new SettingsError("解約月を確認してください");
      return postExpenseAllocations(tx, year, date, options, undefined, data);
    }
    const { year, date } = await lockTarget(tx, month, options, "prepaid");
    return postExpenseAllocations(tx, year, date, options, undefined, data);
  });
}

export async function postYearEndExpenses(
  db: Db,
  yearId: string,
  options: ActorOptions,
  confirmed: Confirmed,
) {
  return runInTransaction(db, async (tx) => {
    await requireAccountant(tx, options);
    const year = await lockClosingYear(tx, yearId);
    const date = fromDbDate(year.endDate);
    if (date.slice(0, 7) > todayInJapan().slice(0, 7))
      throw new SettingsError("未来の月には登録できません");
    return postExpenseAllocations(tx, year, date, options, confirmed);
  });
}

export async function voidYearEndExpenses(
  db: Db,
  yearId: string,
  reason: string,
  options: ActorOptions,
) {
  const data = yearEndVoidSchema.parse({ reason });
  return runInTransaction(db, async (tx) => {
    await requireAccountant(tx, options);
    const before = await tx.fiscalYear.findUniqueOrThrow({ where: { id: yearId } });
    const lockedTrades = await lockRefundTrades(tx, fromDbDate(before.endDate));
    const year = await lockClosingYear(tx, yearId);
    return voidExpenseAllocations(
      tx,
      fromDbDate(year.endDate),
      data.reason,
      options,
      lockedTrades,
      voidEntryInYearEnd,
    );
  });
}
