import {
  bookOnlyPurchase,
  BOOK_ONLY_REASONS,
  expenseTaxRate,
  isReservedAccount,
  taxCategoryCodeOn,
  walletAccountIdsOf,
  type CalendarDate,
} from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { lockSettings, runInTransaction } from "./transaction";

const include = { account: true, taxCategory: true } as const;
const BROKEN_MAPPING = "設定 › 経費の種類 で勘定科目と税区分を選び直してください";
const schema = z.object({
  id: z.string().max(64).optional(),
  name: z.string().trim().min(1).max(40),
  description: z.string().trim().max(120).nullish(),
  accountId: z.string().min(1).max(64),
  taxCategoryCode: z.string().min(1).max(64),
  isActive: z.boolean(),
  transportDefault: z.boolean(),
  unitPriceTenths: z
    .number()
    .int()
    .min(1, "単価を 0.1 円以上で入力してください")
    .max(99_999, "単価を 9,999.9 円以下で入力してください")
    .nullish(),
  bookOnlyReason: z
    .string()
    .refine((value) => BOOK_ONLY_REASONS.some((row) => row.key === value))
    .nullish(),
});

const DEFAULTS = [
  ["電車・バス", "5360"],
  ["タクシー", "5360"],
  ["宿泊", "5360"],
  ["会議の飲食", "5370"],
  ["書籍・資料", "5420"],
  ["文房具・消耗品", "5330"],
  ["郵送・通信", "5320"],
  ["ソフトウェア", "5325"],
  ["修繕", "5340"],
  ["広告", "5350"],
] as const;
const PICKABLE_KINDS = new Set(["expense", "asset", "liability"]);

export async function bootstrapExpenseItems(db: Db, actor: string): Promise<void> {
  const tax = await db.taxCategory.findUnique({ where: { code: "purchase_10" } });
  if (!tax) return;
  const accounts = await db.account.findMany({
    where: { code: { in: DEFAULTS.map(([, code]) => code) }, isActive: true },
  });
  const rows = DEFAULTS.flatMap(([name, code], index) => {
    const account = accounts.find((row) => row.code === code);
    return account
      ? [
          {
            id: `standard-expense-${index + 1}`,
            name,
            accountId: account.id,
            taxCategoryCode: tax.code,
            sortOrder: (index + 1) * 10,
            transportDefault: index === 0 && tax.isActive,
          },
        ]
      : [];
  });
  const created = await db.expenseItem.createMany({ data: rows, skipDuplicates: true });
  if (created.count > 0) {
    await appendAuditLog(db, {
      actor,
      entity: "expense_item",
      action: "expense_item.bootstrap",
      after: { count: created.count },
    });
  }
}

export async function listExpenseItems(db: Db) {
  const [items, wallets] = await Promise.all([
    db.expenseItem.findMany({ include, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }),
    db.wallet.findMany({ where: { isActive: true }, select: { accountId: true, isActive: true } }),
  ]);
  const walletAccounts = walletAccountIdsOf(wallets);
  return items.map((item) => {
    const canPost =
      item.account.isActive &&
      PICKABLE_KINDS.has(item.account.kind) &&
      !isReservedAccount(item.account, walletAccounts) &&
      item.taxCategory.direction !== "sales";
    return {
      ...item,
      canPost,
      problem: canPost && item.taxCategory.isActive ? null : BROKEN_MAPPING,
    };
  });
}

/** The tax category an item gives a line of this date (02 §3). */
export function expenseItemTaxOn(
  item: { taxCategoryCode: string; accountCode: string },
  date: CalendarDate,
): string {
  return taxCategoryCodeOn(item.taxCategoryCode, {
    date,
    origin: "default",
    accountCode: item.accountCode,
  });
}

export async function resolveExpenseItem(db: Db, id: string) {
  return expenseItemMapping(await listExpenseItems(db), id);
}

export function expenseItemMapping(
  items: Awaited<ReturnType<typeof listExpenseItems>>,
  id: string,
  override = false,
) {
  const row = items.find((item) => item.id === id);
  if (!row?.isActive || !row.canPost || (!override && row.problem)) {
    throw new SettingsError(row?.problem ?? "有効な経費の種類を選んでください", {
      field: "itemId",
    });
  }
  return {
    name: row.name,
    accountId: row.accountId,
    accountCode: row.account.code,
    taxCategoryCode: row.taxCategoryCode,
    unitPriceTenths: row.unitPriceTenths,
  };
}

export function saveExpenseItem(db: Db, input: unknown, actor: string) {
  const { id, ...data } = schema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "expenses");
    const rows = await listExpenseItems(tx);
    const before = id ? rows.find((row) => row.id === id) : undefined;
    if (id && !before) throw new SettingsError("種類が見つかりません");
    const [account, tax, wallets] = await Promise.all([
      tx.account.findUnique({ where: { id: data.accountId } }),
      tx.taxCategory.findUnique({ where: { code: data.taxCategoryCode } }),
      tx.wallet.findMany({
        where: { isActive: true },
        select: { accountId: true, isActive: true },
      }),
    ]);
    if (
      data.isActive &&
      (!account?.isActive ||
        !PICKABLE_KINDS.has(account.kind) ||
        isReservedAccount(account, walletAccountIdsOf(wallets)) ||
        !tax?.isActive ||
        tax.direction === "sales")
    ) {
      throw new SettingsError(BROKEN_MAPPING);
    }
    if (rows.some((row) => row.name === data.name && row.id !== id)) {
      throw new SettingsError("同じ名前の種類があります", { field: "name" });
    }
    if (data.bookOnlyReason && expenseTaxRate(data.taxCategoryCode) === "none") {
      throw new SettingsError("登録番号が不要な特例は、課税仕入の税区分のときに選べます");
    }
    if (
      data.unitPriceTenths &&
      (data.transportDefault ||
        data.bookOnlyReason === "public_transport" ||
        bookOnlyPurchase(data.taxCategoryCode)?.reason.key === "public_transport")
    ) {
      throw new SettingsError("距離の精算は交通費の既定・公共交通機関の特例に設定できません");
    }
    const transportDefault = data.isActive && data.transportDefault;
    if (transportDefault) {
      const previous = rows.find((row) => row.transportDefault && row.id !== id);
      if (previous) {
        await tx.expenseItem.update({
          where: { id: previous.id },
          data: { transportDefault: false },
        });
        await appendAuditLog(tx, {
          actor,
          entity: "expense_item",
          action: "expense_item.update",
          entityId: previous.id,
          before: { transportDefault: true },
          after: { transportDefault: false },
        });
      }
    }
    const values = { ...data, description: data.description || null, transportDefault };
    const row = id
      ? await tx.expenseItem.update({ where: { id }, data: values })
      : await tx.expenseItem.create({
          data: { ...values, id: newId(), sortOrder: (rows.at(-1)?.sortOrder ?? 0) + 10 },
        });
    await appendAuditLog(tx, {
      actor,
      entity: "expense_item",
      action: before ? "expense_item.update" : "expense_item.create",
      entityId: row.id,
      ...(before ? { before } : {}),
      after: row,
    });
    return row;
  });
}

export function moveExpenseItem(db: Db, id: string, direction: "up" | "down", actor: string) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "expenses");
    const rows = await tx.expenseItem.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    });
    const from = rows.findIndex((row) => row.id === id);
    const row = rows[from];
    const other = rows[from + (direction === "up" ? -1 : 1)];
    if (!row || !other) return;
    for (const [before, sortOrder] of [
      [row, other.sortOrder],
      [other, row.sortOrder],
    ] as const) {
      await tx.expenseItem.update({ where: { id: before.id }, data: { sortOrder } });
      await appendAuditLog(tx, {
        actor,
        entity: "expense_item",
        action: "expense_item.update",
        entityId: before.id,
        before: { sortOrder: before.sortOrder },
        after: { sortOrder },
      });
    }
  });
}
