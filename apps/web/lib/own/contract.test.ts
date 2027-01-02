// Requires features: payroll invoicing
import { expect, it } from "vitest";
import { review } from "./approval";
import { validateManifest } from "./contract";

const base = {
  contract: 2,
  serverSha256: "0".repeat(64),
  viewSha256: "0".repeat(64),
  sourceSha256: "0".repeat(64),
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
    { viewSha256: "bad" },
    { sourceSha256: "bad" },
    { boxSha256: base.serverSha256 },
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

it("承認済みの行との差分を使い、縮小・順序変更と追加を区別する", () => {
  const api = { ...read, access: "accountant", allow: ["own:read", "partners.get"] };
  const manifest = validateManifest({
    ...base,
    api: [api],
    pages: [page],
    cards: [card],
    changes: { "invoice.paid": { allow: [] } },
  }).manifest;
  const first = review(manifest, null, false);
  expect(first.required).toBe(true);
  const next = (patch: object) =>
    review(validateManifest({ ...manifest, ...patch }).manifest, first.rows, false);
  expect(next({ version: "2", api: [{ ...api, allow: [...api.allow].reverse() }] }).rows).toEqual(
    first.rows,
  );
  expect(
    next({ api: [{ ...api, access: "owner", allow: ["own:read"] }], pages: [] }).required,
  ).toBe(false);
  expect(next({ api: [{ ...api, access: "viewer" }] }).required).toBe(true);
  expect(next({ api: [{ ...api, path: "/other" }] }).required).toBe(true);
  expect(next({ api: [{ ...api, allow: [...api.allow, "partners.list"] }] }).added).toHaveLength(1);
  expect(next({ tables: { visits: table } }).required).toBe(true);
  expect(
    next({ items: { partner: [{ key: "area", label: "地域", type: "text" }] } }).required,
  ).toBe(true);
  expect(next({ pages: [{ ...page, access: "employee" }] }).required).toBe(true);
  expect(next({ cards: [{ ...card, access: "viewer" }] }).required).toBe(true);
  expect(next({ changes: { "partner.created": { allow: [] } } }).required).toBe(true);
  expect(review(validateManifest(base).manifest, null, false).required).toBe(true);
});
