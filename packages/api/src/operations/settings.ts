import { settingsResource } from "../resources";
import {
  listAccounts,
  listFiscalYears,
  listSegments,
  listTaxCategories,
  listWallets,
  todayInJapan,
  type Db,
} from "@niho-finance/db";
import {
  ACCOUNT_KINDS,
  FISCAL_YEAR_STATUSES,
  TAX_DIRECTIONS,
  WALLET_KINDS,
} from "@niho-finance/ledger";
import { z } from "zod";
import { pageInput, pageOf, pageOutput } from "../fields";
import { defineOperation, type OperationGroup } from "../operation";

/** One of the short lists of 設定. `cursor` tells its items apart. */
function listOperation<Name extends string, Item extends z.ZodObject>(list: {
  name: Name;
  summary: string;
  path: string;
  item: Item;
  cursor: (item: z.input<Item>) => string;
  load: (db: Db) => Promise<z.input<Item>[]>;
}) {
  return defineOperation({
    name: list.name,
    summary: list.summary,
    method: "GET",
    path: list.path,
    scope: "settings:read",
    access: "viewer",
    feature: null,
    input: z.strictObject(pageInput),
    output: pageOutput(list.item),
    run: async (db, input) => pageOf(await list.load(db), input, list.cursor),
  });
}

const date = z.iso.date();

const accounts = listOperation({
  name: "accounts.list",
  summary: "勘定科目の一覧",
  path: "/accounts",
  item: z
    .object({
      code: z.string(),
      name: z.string(),
      kind: z.enum(ACCOUNT_KINDS),
      defaultTaxCategoryCode: z.string().nullable(),
      isActive: z.boolean(),
    })
    .meta({ id: "Account" }),
  cursor: ({ code }) => code,
  load: listAccounts,
});

const taxCategories = listOperation({
  name: "tax_categories.list",
  summary: "税区分の一覧",
  path: "/tax-categories",
  item: z
    .object({
      code: z.string(),
      name: z.string(),
      direction: z.enum(TAX_DIRECTIONS),
      rates: z
        .array(
          z.object({
            from: date,
            to: date.nullable(),
            ratePercent: z.number(),
            deductiblePercent: z.number().nullable(),
          }),
        )
        .describe("税率と控除できる割合。取引の日で決まる"),
      isActive: z.boolean(),
    })
    .meta({ id: "TaxCategory" }),
  cursor: ({ code }) => code,
  load: async (db) =>
    (await listTaxCategories(db, { on: todayInJapan() })).map((category) => ({
      ...category,
      rates: category.rules
        .filter((rule) => rule.enabled)
        .map((rule) => ({ ...rule, from: rule.effectiveFrom, to: rule.effectiveTo })),
    })),
});

const segments = listOperation({
  name: "segments.list",
  summary: "セグメントの一覧",
  path: "/segments",
  item: z
    .object({ code: z.string(), name: z.string(), isActive: z.boolean() })
    .meta({ id: "Segment" }),
  cursor: ({ code }) => code,
  load: listSegments,
});

const wallets = listOperation({
  name: "wallets.list",
  summary: "口座の一覧",
  path: "/wallets",
  item: z
    .object({
      id: z.string(),
      name: z.string(),
      kind: z.enum(WALLET_KINDS),
      accountCode: z.string(),
      isActive: z.boolean(),
    })
    .meta({ id: "Wallet" }),
  cursor: ({ id }) => id,
  load: listWallets,
});

const fiscalYears = listOperation({
  name: "fiscal_years.list",
  summary: "会計期間の一覧",
  path: "/fiscal-years",
  item: z
    .object({
      no: z.int().describe("第 n 期"),
      startDate: date,
      endDate: date,
      status: z.enum(FISCAL_YEAR_STATUSES),
      lockedThrough: date.nullable().describe("この日までは締めてあり、登録できない"),
    })
    .meta({ id: "FiscalYear" }),
  cursor: ({ no }) => String(no),
  load: listFiscalYears,
});

export const settingsOperations = {
  resource: settingsResource.resource,
  label: settingsResource.label,
  contents: settingsResource.contents,
  operations: [accounts, taxCategories, segments, wallets, fiscalYears],
} as const satisfies OperationGroup;
