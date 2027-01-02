import { z } from "zod";
import { OPERATION_GROUPS } from "@niho-finance/api";
import { webhookNames } from "@niho-finance/db";
import { targets, validateItems } from "./items";

const name = z.string().regex(/^[a-z0-9_]{1,63}$/);
const label = z.string().min(1).max(200).regex(/\S/);
const path = z
  .string()
  .max(200)
  .regex(/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/);
const access = z.enum(["owner", "accountant", "viewer", "employee", "payroll"]).optional();
const target = z.enum(targets);
const item = { key: z.string().max(63), label };
const fields = z
  .array(
    z.union([
      z.strictObject({ ...item, type: z.enum(["text", "number", "date", "check"]) }),
      z.strictObject({ ...item, type: z.literal("select"), options: z.array(label).max(100) }),
    ]),
  )
  .max(30);
const allow = z.array(z.string().max(100)).max(128);
const columns = z.array(name).min(1).max(32);
const column = z.strictObject({
  type: z.enum([
    "text",
    "boolean",
    "integer",
    "bigint",
    "numeric",
    "date",
    "timestamptz",
    "uuid",
    "jsonb",
  ]),
  null: z.boolean().optional(),
  default: z
    .union([
      z
        .string()
        .max(4096)
        .regex(/^[^\0\p{Surrogate}]*$/u),
      z.boolean(),
      z.number().finite(),
    ])
    .optional(),
  references: z.strictObject({ table: name, column: name.optional() }).optional(),
});
const tables = z.record(
  name,
  z.strictObject({
    title: label.optional(),
    columns: z.record(name, column),
    key: columns.optional(),
    unique: z.array(columns).max(64).optional(),
    index: z.array(columns).max(64).optional(),
  }),
);
export type Tables = z.infer<typeof tables>;
export type Column = z.infer<typeof column>;
export const finance = z.strictObject({ contract: z.literal(2), version: label });
const schema = finance.extend({
  serverSha256: z.string().regex(/^[a-f0-9]{64}$/),
  viewSha256: z.string().regex(/^[a-f0-9]{64}$/),
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  api: z
    .array(
      z.strictObject({
        path,
        title: label.optional(),
        access,
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
        allow,
      }),
    )
    .max(128),
  pages: z
    .array(z.strictObject({ path, access, title: label, nav: z.boolean().optional() }))
    .max(64),
  cards: z.array(z.strictObject({ on: target, access, title: label })).max(4),
  items: z.partialRecord(target, fields),
  changes: z.partialRecord(
    z.enum(webhookNames),
    z.strictObject({ allow, payroll: z.boolean().optional() }),
  ),
  tables,
});
export type Manifest = z.infer<typeof schema>;

/** 記録した版の表だけを読む。宣言のほかの所は、本体の版で形が変わる。 */
export function recordedTables(manifest: { tables?: unknown }) {
  const recorded = tables.parse(manifest.tables);
  validateTables(recorded);
  return recorded;
}
export type Route = Manifest["api"][number];

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error("own: " + reason);
}
function distinct(values: string[]) {
  check(new Set(values).size === values.length, "duplicate declaration");
}
function validDefault({ type, default: value }: Column) {
  if (value === undefined) return true;
  switch (type) {
    case "text":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= -2147483648 &&
        value <= 2147483647
      );
    case "bigint":
      return (
        Number.isSafeInteger(value) ||
        (typeof value === "string" &&
          /^-?\d+$/.test(value) &&
          BigInt(value) >= -(2n ** 63n) &&
          BigInt(value) < 2n ** 63n)
      );
    case "numeric":
      return (
        typeof value === "number" || (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value))
      );
    case "uuid":
      return value === "uuid" || z.uuid().safeParse(value).success;
    case "date":
      return z.iso.date().safeParse(value).success;
    case "timestamptz":
      return value === "now" || z.iso.datetime({ offset: true }).safeParse(value).success;
    case "jsonb":
      return true;
  }
}
function validateTables(tables: Tables) {
  check(
    Object.keys(tables).length <= 64 && !Object.hasOwn(tables, "own_migration"),
    "invalid tables",
  );
  for (const table of Object.values(tables)) {
    const keys = Object.keys(table.columns);
    check(keys.length > 0 && keys.length <= 128, "invalid columns");
    const lists = [
      ...(table.key ? [table.key] : []),
      ...(table.unique ?? []),
      ...(table.index ?? []),
    ];
    distinct((table.index ?? []).map((keys) => JSON.stringify(keys)));
    distinct((table.unique ?? []).map((keys) => JSON.stringify(keys)));
    for (const list of lists) {
      distinct(list);
      check(
        list.every((k) => Object.hasOwn(table.columns, k)),
        "unknown column",
      );
    }
    for (const key of table.key ?? []) check(!table.columns[key]?.null, "nullable key");
    for (const col of Object.values(table.columns)) {
      check(validDefault(col), "invalid default");
      if (!col.references) continue;
      const ref = tables[col.references.table];
      const key = col.references.column ?? ref?.key?.[0];
      check(
        ref &&
          key &&
          Object.hasOwn(ref.columns, key) &&
          ref.columns[key]?.type === col.type &&
          [ref.key, ...(ref.unique ?? [])].some((list) => list?.length === 1 && list[0] === key),
        "invalid reference",
      );
    }
  }
}

export function validateManifest(raw: unknown, pastPayroll = false) {
  check(Buffer.byteLength(JSON.stringify(raw) ?? "") <= 1024 * 1024, "manifest too large");
  const parsed = schema.safeParse(raw);
  check(parsed.success, "invalid manifest (contract 2 required)");
  const manifest = parsed.data;
  validateItems(manifest.items);
  validateTables(manifest.tables);
  distinct(manifest.api.map((a) => a.method + " " + a.path));
  distinct(manifest.pages.map((p) => p.path));
  distinct(manifest.cards.map((c) => c.on));
  const operations = OPERATION_GROUPS.flatMap((g) => g.operations);
  let payroll = false;
  for (const entry of [...manifest.api, ...Object.values(manifest.changes)]) {
    if (!entry) continue;
    distinct(entry.allow);
    for (const permission of entry.allow) {
      const get = "method" in entry && entry.method === "GET";
      if (permission === "own:read" || permission === "own:write") {
        check(!get || permission === "own:read", "GET write");
        continue;
      }
      const values = /^values:(read|write):(.+)$/.exec(permission);
      if (values) {
        check(!get || values[1] === "read", "GET write");
        check(
          Object.hasOwn(manifest.items, values[2]!) &&
            manifest.items[values[2] as keyof typeof manifest.items]?.length,
          "unknown values",
        );
        continue;
      }
      const operation = operations.find((op) => op.name === permission && op.scope !== null);
      check(operation, "unknown operation");
      check(!get || operation.method === "GET", "GET write");
      if (operation.access === "payroll") {
        payroll = true;
        check(
          "method" in entry ? entry.access === "payroll" : entry.payroll,
          "payroll permission required",
        );
      }
    }
  }
  if (manifest.changes["payroll.confirmed"])
    check(manifest.changes["payroll.confirmed"].payroll, "payroll permission required");
  payroll ||= Object.values(manifest.changes).some((change) => change?.payroll);
  if (payroll || pastPayroll) {
    for (const entry of [
      ...manifest.pages,
      ...manifest.cards,
      ...manifest.api.filter((a) => a.allow.some((p) => p.startsWith("own:"))),
    ])
      check(entry.access === "payroll", "payroll access required");
  }
  return { manifest, payroll };
}
