import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { check, resolveConfig } from "prettier";
import ts from "typescript";
import { inspect } from "./build.ts";
import { entries, root, selectedFeatures } from "./entries.ts";
import { externalHosts } from "./hosts.ts";
import { registries } from "./graph.ts";
import { pruneLock } from "./lock.ts";
import { registry, selectTests, sampleDirs, sources, visitSample } from "./sources.ts";
import { attendance } from "../../packages/api/src/features/attendance.ts";
import { payroll } from "../../packages/api/src/features/payroll.ts";
import { OPERATION_GROUPS } from "../../packages/api/src/operations/index.ts";
import { changeOperations } from "../../packages/api/src/operations/changes.ts";

void test("the contracts build retains the CSV exports used by importers", () => {
  const { files, rewritten } = sources(selectedFeatures(["contracts"]));
  const ledger = rewritten.get("packages/ledger/src/index.ts") ?? "";
  for (const name of ["csv-decode", "csv-table"]) {
    assert.ok(files.includes("packages/ledger/src/" + name + ".ts"));
    assert.ok(ledger.includes('from "./' + name + '"'));
  }
});

void test("registry order follows the application, not the command line", () => {
  for (const file of registries) {
    const content = registry(readFileSync(join(root, file), "utf8"), ["payroll", "attendance"]);
    assert.doesNotMatch(content, /books|expenses|invoicing|journalExport/);
    assert.match(content, /attendance/);
    assert.match(content, /payroll/);
    assert.equal(content.indexOf("attendance, payroll") >= 0, !file.includes("/db/"));
  }
  const web = readFileSync(join(root, "apps/web/features/index.ts"), "utf8");
  assert.match(
    registry(web, ["customers", "deal-profit", "hours"]),
    /= \[customers, dealProfit, hours\];/,
  );
});

void test("web entries include shared routes once and only selected pages", () => {
  const files = entries(selectedFeatures(["payroll", "attendance", "attendance"]));
  assert.equal(new Set(files).size, files.length);
  for (const path of [
    "api/own/[...path]/route.ts",
    "own/[...path]/page.tsx",
    "(app)/settings/own/page.tsx",
    "(app)/attendance/page.tsx",
    "(app)/employees/page.tsx",
    "(app)/payroll/page.tsx",
    "instrumentation.ts",
    "proxy.ts",
  ]) {
    assert.ok(
      files.some((file) => file.endsWith(path)),
      path,
    );
  }
  assert.ok(!files.some((file) => file.includes("/expenses/")));
  assert.throws(() => selectedFeatures(["../attendance"]));
  assert.deepEqual(selectedFeatures(["customers"]), ["customers", "deal-profit", "hours"]);
  assert.deepEqual(selectedFeatures(["attendance", "customers"]), [
    "attendance",
    "customers",
    "deal-profit",
    "hours",
  ]);
  assert.ok(
    entries(selectedFeatures(["customers"])).some((file) =>
      file.endsWith("customers/profit/export/route.ts"),
    ),
  );
  const customers = entries(["customers"]);
  assert.ok(customers.some((file) => file.endsWith("customers/deals/page.tsx")));
  assert.ok(
    !customers.some(
      (file) => file.includes("/customers/profit/") || file.includes("/customers/deals/[id]/"),
    ),
  );
  assert.ok(!customers.some((file) => file.includes("/hours/")));
  const contracts = entries(selectedFeatures(["contracts"]));
  assert.ok(contracts.some((file) => file.endsWith("api/jobs/read-document/route.ts")));
  for (const step of ["prepare", "upload", "complete"])
    assert.ok(contracts.some((file) => file.endsWith("api/documents/" + step + "/route.ts")));
  assert.ok(contracts.some((file) => file.endsWith("contracts/export/route.ts")));
  assert.ok(contracts.some((file) => file.endsWith("contracts/[id]/files/[documentId]/route.ts")));
  const workflow = entries(selectedFeatures(["workflow"]));
  assert.ok(workflow.some((file) => file.endsWith("me/requests/[id]/pdf/route.ts")));
  assert.ok(workflow.some((file) => file.endsWith("settings/request-forms/page.tsx")));
  assert.ok(!workflow.some((file) => file.includes("/me/expenses/")));
  const hours = entries(["hours"]);
  assert.ok(hours.some((file) => file.endsWith("me/hours/page.tsx")));
  assert.ok(hours.some((file) => file.endsWith("customers/hours/settings/page.tsx")));
  const profit = entries(["deal-profit"]);
  assert.ok(profit.some((file) => file.endsWith("customers/deals/[id]/page.tsx")));
  assert.ok(profit.some((file) => file.endsWith("customers/profit/page.tsx")));
  const orders = "(app)/expenses/orders/[id]/payable/page.tsx";
  assert.ok(!entries(selectedFeatures(["expenses"])).some((file) => file.endsWith(orders)));
  assert.ok(entries(selectedFeatures(["invoicing"])).some((file) => file.endsWith(orders)));
});

void test("tests need all their imports and declared features", () => {
  const file = join(root, "packages/api/test/employees.test.ts");
  const files = new Set(
    ["../db/src/index.ts", "../db/src/audit.ts", "src/operations/employees.ts", "src/run.ts"].map(
      (path) => join(root, "packages/api", path),
    ),
  );
  const full = join(root, "packages/api/test/operations.test.ts");
  assert.deepEqual([...selectTests(files, [file, full], ["attendance"])], [file]);
  files.delete(join(root, "packages/api/src/run.ts"));
  assert.equal(selectTests(files, [file], ["attendance"]).size, 0);
});

void test("lock keeps nested versions, transitive dependencies and optional platforms", () => {
  const items = {
    "node_modules/a": { dependencies: { b: "1", x: "2" }, optionalDependencies: { os: "1" } },
    "node_modules/a/node_modules/x": { version: "2" },
    "node_modules/b": { dependencies: { c: "1" } },
    "node_modules/c": { dependencies: { x: "1" } },
    "node_modules/os": { optional: true, os: ["linux"], cpu: ["arm64"] },
    "node_modules/x": { version: "1" },
    "node_modules/unused": { version: "1" },
  };
  const result = pruneLock(items, { "": { dependencies: { a: "1" } } });
  assert.deepEqual(
    Object.keys(result).sort(),
    ["", ...Object.keys(items).filter((key) => !key.endsWith("unused"))].sort(),
  );
  assert.deepEqual(result["node_modules/os"], items["node_modules/os"]);
  assert.throws(() => pruneLock(items, { "": { dependencies: { missing: "1" } } }));
});

void test("forbidden references fail even in comments and filenames", () => {
  for (const value of [
    "NIHO アプリ",
    "books.niho.life",
    "niho-finance-prod",
    "niho-finance-core",
    "github.com/example/niho-finance",
  ]) {
    assert.throws(() => inspect("file.ts", "// " + value));
  }
  assert.throws(() => inspect("niho-finance-core/config.json", ""));
  inspect("packages/db/prisma/schema.prisma", "NIHO アプリ");
  inspect("packages/db/prisma/migrations/001/migration.sql", "NIHO アプリ");
  inspect("file.ts", "NIHO Office Copyright (c) NIHO. Google Cloud");
});

void test("attendance operations and shared employees", () => {
  const groups = [...attendance, changeOperations];
  assert.deepEqual(
    groups.map((group) => group.resource),
    ["attendance", "employees", "changes"],
  );
  assert.equal(new Set([...attendance, ...payroll]).size, 4);
  assert.deepEqual(
    OPERATION_GROUPS.map((group) => group.resource),
    [
      "settings",
      "partners",
      "entries",
      "invoices",
      "reports",
      "documents",
      "payables",
      "attendance",
      "employees",
      "expenses",
      "payroll",
      "customers",
      "deals",
      "hours",
      "changes",
    ],
  );
});

void test("samples depend on the available reads", () => {
  assert.deepEqual(sampleDirs(["attendance"]), ["apps/web/samples/own-employees"]);
  assert.deepEqual(sampleDirs(["payroll"]), ["apps/web/samples/own-employees"]);
  assert.deepEqual(sampleDirs(["invoicing"]), ["apps/web/samples/own"]);
  assert.deepEqual(sampleDirs(["expenses", "attendance"]), [
    "apps/web/samples/own",
    "apps/web/samples/own-employees",
  ]);
});

void test("a sample stays formatted without the parts of other features", async () => {
  const file = join(root, "apps/web/samples/own/server.ts");
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const options = { ...(await resolveConfig(file)), filepath: file };
  for (const invoices of [true, false])
    for (const customers of [true, false]) {
      const sample = visitSample(source, true, invoices, customers);
      assert.equal(sample.includes("industry"), customers);
      assert(await check(sample, options));
    }
});

void test("collects URL hosts, document links and literal service names", () => {
  const source = [
    'fetch("https://api.example.org:8443/path")',
    '<a href="https://docs.example.net/start"/>',
    'const host = "smtp.example.org"',
    "const issuer = /^https:\\/\\/login\\.example\\.org\\//",
    "// https://comment.example.org",
    'const demo = "http://localhost"',
  ].join("\n");
  assert.deepEqual(
    [...externalHosts(source)],
    ["api.example.org", "docs.example.net", "smtp.example.org", "login.example.org"],
  );
});
