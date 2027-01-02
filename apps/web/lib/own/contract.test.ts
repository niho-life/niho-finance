// Requires features: payroll invoicing
import { expect, it } from "vitest";
import { validateManifest } from "./contract";

const base = {
  contract: 2,
  serverSha256: "0".repeat(64),
  version: "1",
  api: [],
  items: {},
  pages: [],
  cards: [],
  changes: {},
  tables: {},
};
const read = { path: "/read", method: "GET", allow: ["own:read"] };
const table = { columns: { id: { type: "uuid", default: "uuid" } }, key: ["id"] };
const page = { path: "/page", title: "記録" };
const card = { on: "partner", title: "記録" };
it("厳密な宣言と版の操作を検査する", () => {
  for (const invalid of [
    { contract: 1 },
    { unknown: true },
    { serverSha256: "bad" },
    { version: "" },
    { api: [{ ...read, extra: 1 }] },
    { api: [read, read] },
    { api: [{ method: "GET", path: "/read" }] },
    { items: { partner: [{ key: "a", label: "項目", type: "text", extra: true }] } },
    { pages: [page, page] },
    { cards: [card, card] },
    { changes: { unknown: { allow: [] } } },
    ...[
      "own:write",
      "partners.create",
      "values:write:partner",
      "values:read:partner",
      "unknown",
    ].map((a) => ({ api: [{ ...read, allow: [a] }] })),
  ])
    expect(() => validateManifest({ ...base, ...invalid })).toThrow();
});
it("表名と列名、既定、参照先を検査する", () => {
  for (const tables of [
    { "bad-name": table },
    { ["a".repeat(64)]: table },
    { own_migration: table },
    { a: { columns: { id: { type: "serial" } } } },
    { a: { columns: { id: { type: "text", default: "x", sql: "x" } } } },
    { a: { columns: { id: { type: "bigint", default: 1.5 } } } },
    { a: { columns: { id: { type: "uuid", default: "now" } } } },
    { a: { columns: { id: { type: "text", references: { table: "public" } } } } },
    { a: table, b: { columns: { id: { type: "integer", references: { table: "a" } } } } },
    { a: { ...table, index: [["missing"]] } },
  ])
    expect(() => validateManifest({ ...base, tables })).toThrow();
  expect(
    validateManifest({
      ...base,
      tables: {
        select: table,
        order: { columns: { from: { type: "uuid", references: { table: "select" } } } },
      },
    }).manifest.tables,
  ).toHaveProperty("select");
});
it("現在と過去の給与の権限を検査する", () => {
  const changes = { "payroll.confirmed": { allow: [], payroll: true } };
  const payroll = { ...base, changes };
  expect(validateManifest(payroll).payroll).toBe(true);
  expect(() =>
    validateManifest({ ...base, changes: { "payroll.confirmed": { allow: [] } } }),
  ).toThrow();
  for (const invalid of [{ api: [read] }, { pages: [page] }, { cards: [card] }]) {
    expect(() => validateManifest({ ...payroll, ...invalid })).toThrow();
    expect(() => validateManifest({ ...base, ...invalid }, true)).toThrow();
  }
  const access = "payroll";
  const api = [
    { ...read, access },
    { ...read, access, path: "/salary", allow: ["payroll.get"] },
  ];
  expect(
    validateManifest({ ...base, api, pages: [{ ...page, access }], cards: [{ ...card, access }] })
      .payroll,
  ).toBe(true);
});
