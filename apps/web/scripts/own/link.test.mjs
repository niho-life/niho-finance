import { test } from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { link } from "./link.mjs";
import { migrations } from "../../../../packages/db/scripts/own-migrate.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "finance-own-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "own");
  mkdirSync(dir);
  writeFileSync(join(dir, "finance.json"), '{"contract":1}');
  writeFileSync(join(dir, "server.ts"), "export default {}");
  return dir;
}

test("空の宣言と別の場所の入口", (t) => {
  const dir = fixture(t);
  const out = join(dir, "../linked");
  const read = () => readFileSync(join(out, "server.ts"), "utf8");
  const saved = process.env.OWN_DIR;
  t.after(() => {
    if (saved === undefined) delete process.env.OWN_DIR;
    else process.env.OWN_DIR = saved;
  });
  delete process.env.OWN_DIR;
  link(join(dir, "../missing"), false, out);
  assert.equal(read(), "export default { api: [] };\n");
  process.env.OWN_DIR = dir;
  link(undefined, false, out);
  assert.match(read(), /from ".\/source\/server"/);
  assert.match(read(), /source\/finance.json/);
});
test("読み込みの形とリンクを検査する", (t) => {
  const dir = fixture(t);
  const file = join(dir, "server.ts");
  writeFileSync(join(dir, "module.ts"), 'export * from "#finance/server"');
  writeFileSync(
    file,
    'import "./module"; import {z} from "zod"; import type {ReactNode} from "react"',
  );
  link(dir, true);
  for (const code of [
    'import "fs"',
    'import type {Db} from "@niho-finance/db"',
    'import("fs")',
    'require("fs")',
    'export * from "fs"',
    'type X=import("fs").X',
    "import(value)",
    'import "../elsewhere"',
  ]) {
    writeFileSync(file, code);
    assert.throws(() => link(dir, true), code);
  }
  writeFileSync(file, "");
  for (const forbidden of ["package.json", "node_modules"]) {
    const path = join(dir, forbidden);
    mkdirSync(path);
    assert.throws(() => link(dir, true), new RegExp(forbidden));
    rmSync(path, { recursive: true });
  }
  symlinkSync(join(dir, ".."), join(dir, "outside"));
  assert.throws(() => link(dir, true), /outside/);
});
test("番号を移行の前に検査する", (t) => {
  const dir = fixture(t);
  writeFileSync(join(dir, "finance.json"), '{"contract":2,"version":"private"}');
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "packages/db/scripts/own-migrate.mjs", "--check"],
    { env: { ...process.env, OWN_DIR: dir }, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^own contract 2 .*1。.*そろえてください\n$/);
});
test("移行の欠番と重複を拒否する", (t) => {
  const dir = fixture(t);
  const folder = join(dir, "migrations");
  mkdirSync(folder);
  writeFileSync(join(folder, "0002_b.sql"), "SELECT 2");
  assert.throws(() => migrations(dir), /without a gap/);
  writeFileSync(join(folder, "0001_a.sql"), "SELECT 1");
  assert.deepEqual(
    migrations(dir).map((f) => f.number),
    [1, 2],
  );
  writeFileSync(join(folder, "0002_c.sql"), "SELECT 2");
  assert.throws(() => migrations(dir), /without a gap/);
});
