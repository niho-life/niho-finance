import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { closure, entrance } from "./graph.ts";

function files(sources: Record<string, string>, all = false) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "features-"));
  try {
    for (const [name, content] of Object.entries({
      "apps/web/tsconfig.json": JSON.stringify({
        compilerOptions: {
          moduleResolution: "Bundler",
          paths: { "@example/core": ["../../packages/core/src/index.ts"] },
        },
      }),
      ...sources,
    })) {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
    const graph = closure(["apps/web/page.ts"], { root, features: ["attendance"], all });
    return [...graph.keys()].map((path) => relative(root, path));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

void test("ignores type imports and type exports, including mixed lists", () => {
  assert.deepEqual(
    files({
      "apps/web/page.ts":
        'import type { A } from "./types"; import { type B, c } from "./value"; export { type A } from "./types";',
      "apps/web/types.ts": "export type A = string;",
      "apps/web/value.ts": "export type B = number; export const c = 1;",
    }),
    ["apps/web/page.ts", "apps/web/value.ts"],
  );
});

void test("follows a renamed workspace export to its declaration", () => {
  assert.deepEqual(
    files({
      "apps/web/page.ts": 'import { value as local } from "@example/core";',
      "packages/core/src/index.ts":
        'export { original as value } from "./actual"; export * from "./unused";',
      "packages/core/src/actual.ts": "export const original = 1;",
      "packages/core/src/unused.ts": "export const unused = 2;",
    }),
    ["apps/web/page.ts", "packages/core/src/actual.ts"],
  );
});

void test("selects only the requested feature in both registries", () => {
  const sources: Record<string, string> = {
    "apps/web/page.ts": 'import "./features"; import "../../packages/db/src/features";',
  };
  for (const folder of ["apps/web/features", "packages/db/src/features"]) {
    sources[folder + "/index.ts"] = 'import "./books"; import "./attendance";';
    sources[folder + "/attendance.ts"] = 'import "./shared";';
    sources[folder + "/shared.ts"] = "";
    sources[folder + "/books.ts"] = "";
  }
  assert.deepEqual(files(sources), [
    "apps/web/page.ts",
    "apps/web/features/index.ts",
    "packages/db/src/features/index.ts",
    "apps/web/features/attendance.ts",
    "packages/db/src/features/attendance.ts",
    "apps/web/features/shared.ts",
    "packages/db/src/features/shared.ts",
  ]);
});

void test("follows every literal import form and refuses a computed one", () => {
  const sources = {
    "apps/web/a.ts": "export = 1;",
    "apps/web/b.ts": "export const b = 1;",
  };
  assert.deepEqual(
    files({
      ...sources,
      "apps/web/page.ts": 'import a = require("./a"); void import(`./b`); export { a };',
    }),
    ["apps/web/page.ts", "apps/web/a.ts", "apps/web/b.ts"],
  );
  assert.throws(
    () => files({ "apps/web/page.ts": 'const name = "./a"; void import(name);' }),
    /computed import in apps\/web\/page\.ts/,
  );
});

void test("export follows only the named type and retains whole declarations", () => {
  const source =
    'export * from "./unused"; export { type A, B } from "./actual"; export * from "./data.json";';
  assert.deepEqual(
    files(
      {
        "apps/web/page.ts": 'import type { A as Local } from "@example/core";',
        "packages/core/src/index.ts": source,
        "packages/core/src/actual.ts": "export type A = string; export const B = 1;",
        "packages/core/src/unused.ts": "export const C = 2;",
        "packages/core/src/data.json": "{}",
      },
      true,
    ),
    ["apps/web/page.ts", "packages/core/src/index.ts", "packages/core/src/actual.ts"],
  );
  const index = ts.createSourceFile("/src/index.ts", source, ts.ScriptTarget.Latest);
  assert.equal(
    entrance(index, new Set(["/src/actual.ts", "/src/data.json"])).trim(),
    'export { type A, B } from "./actual"; export * from "./data.json";',
  );
});
