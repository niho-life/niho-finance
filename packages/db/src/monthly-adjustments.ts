import {
  DEPRECIATION_EXPENSE_CODE,
  monthlyDepreciation,
  monthlyInventorySourceId,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import type { Db } from "./audit";
import { getMonthlyCloseAvailability, lockFiscalYears } from "./closing";
import { fromDbDate, todayInJapan, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { type ActorOptions, voidJournalEntryInTransaction } from "./journal";
import type { FiscalYear } from "./prisma";
import { inventoryEntrySchema, yearEndVoidSchema, type InventoryEntryInput } from "./schemas";
import { runInTransaction, type Tx } from "./transaction";
import { resolveUserAccess, roleAtLeast } from "./users";
import {
  loadDepreciationRows,
  loadInventory,
  postAssetDepreciation,
  registerInventory,
} from "./year-end";

type Adjustment = "depreciation" | "inventory";

async function target(db: Db, month: string, today: CalendarDate, write = false) {
  const availability = await getMonthlyCloseAvailability(db, month, today);
  if (availability.state !== "available") return null;
  const year = await db.fiscalYear.findUniqueOrThrow({
    where: { id: availability.fiscalYearId },
    include: { company: { select: { monthlyAdjustmentsEnabled: true } } },
  });
  const date = availability.target;
  if (month === fromDbDate(year.endDate).slice(0, 7)) return null;
  const enabled = year.company.monthlyAdjustmentsEnabled;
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
    if (!saved) return null;
  }
  return { year, date, enabled };
}

async function lockTarget(tx: Tx, month: string, options: ActorOptions, posting: boolean) {
  const access = await resolveUserAccess(tx, options.actor);
  if (
    access.state === "unregistered" ||
    (access.state === "registered" &&
      (access.payrollOnly || !roleAtLeast(access.user.role, "accountant")))
  )
    throw new SettingsError("経理以上の権限が必要です");
  const today = todayInJapan();
  const before = await getMonthlyCloseAvailability(tx, month, today);
  if (before.state !== "available") throw new SettingsError("登録できる月を選んでください");
  await lockFiscalYears(tx, [before.fiscalYearId]);
  const current = await target(tx, month, today, true);
  if (!current || current.year.id !== before.fiscalYearId)
    throw new SettingsError("登録できる月を選んでください");
  if (posting && !current.enabled) throw new SettingsError("月次の決算整理をオンにしてください");
  return current;
}

async function depreciation(db: Db, year: FiscalYear, date: CalendarDate) {
  const rows = await loadDepreciationRows(db, year);
  const posted: string[] = [];
  let disposed = false;
  let total = 0n;
  let later = false;
  const proposals = [];
  for (const row of rows) {
    const entries = row.period.entries;
    const same = entries.find((entry) => entry.entryDate === date);
    if (same) {
      posted.push(same.id);
      if (row.disposedOn && row.disposedOn >= date) disposed = true;
      total += same.amount ?? 0n;
    }
    if (entries.some((entry) => entry.entryDate > date)) later = true;
    const last = entries.reduce<CalendarDate | null>(
      (latest, entry) =>
        entry.entryDate < date && (!latest || entry.entryDate > latest) ? entry.entryDate : latest,
      null,
    );
    const proposal = monthlyDepreciation(row.period, row, date, row.monthlyPosted, last);
    if (proposal.amount > 0n) proposals.push({ row, ...proposal });
  }
  return { posted, total, later, disposed, proposals: posted.length || later ? [] : proposals };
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
  const { year, date, enabled } = current;
  const [assets, inventory, group] = await Promise.all([
    depreciation(db, year, date),
    loadInventory(db, year),
    inventoryGroup(db, year, month),
  ]);
  const rows = enabled
    ? assets.proposals.map(({ row, amount, cumulative, months }) => ({
        assetId: row.assetId,
        name: row.name,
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
      posted: assets.posted.length > 0,
      later: assets.later,
      total: assets.total + rows.reduce((sum, row) => sum + row.amount, 0n),
    },
    inventory: stock,
    pending: Number(rows.length > 0) + Number(stock?.ending === null),
  };
}

export function postMonthlyDepreciation(
  db: Db,
  month: string,
  options: ActorOptions,
  confirmed?: readonly { assetId: string; amount: Money }[],
) {
  return runInTransaction(db, async (tx) => {
    const { year, date } = await lockTarget(tx, month, options, true);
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
    const { year, date } = await lockTarget(tx, month, options, true);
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
    const { year, date } = await lockTarget(tx, month, options, false);
    let ids: string[];
    if (kind === "depreciation") {
      const assets = await depreciation(tx, year, date);
      if (assets.later) throw new SettingsError("後の月の償却を先に取り消してください");
      ids = assets.posted;
      if (assets.disposed) throw new SettingsError("除却・売却を先に取り消してください");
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
