import { test } from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkBundle, checkServer } from "./bundle.mjs";
import { link } from "./link.mjs";
import { inspect } from "../../../../packages/db/scripts/own-version.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "finance-own-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "own");
  mkdirSync(dir);
  writeFileSync(join(dir, "finance.json"), '{"contract":2,"version":"1"}');
  writeFileSync(
    join(dir, "server.ts"),
    'import {defineOwn} from "#finance/server";export default defineOwn({})',
  );
  return dir;
}

test("配る版のファイルとハッシュを検査する", async (t) => {
  const dir = fixture(t);
  const out = join(dir, "../linked");
  await link(dir, false, out, true);
  const dist = join(out, "current");
  const { files, hash } = inspect(dist);
  assert.equal(existsSync(join(dist, "box.mjs")), false);
  assert.equal(existsSync(join(out, "web.tsx")), false);
  assert.match(files["view.html"].toString(), /<script nonce="OWN_NONCE">/);
  assert.match(files["view.html"].toString(), /\.control/);
  assert.doesNotMatch(files["view.html"].toString(), /\.sm\\:grid-cols-3/);
  writeFileSync(join(dir, "finance.json"), '{"contract":1,"version":"1"}');
  await assert.rejects(link(dir, false, out, true));
  assert.equal(inspect(dist).hash, hash);
  assert.match(hash, /^[a-f0-9]{64}$/);
  for (const name of ["server.mjs", "view.html"]) {
    const path = join(dist, name);
    writeFileSync(path, "changed");
    assert.throws(() => inspect(dist), /ハッシュ/);
    writeFileSync(path, files[name]);
  }
  writeFileSync(join(dist, "box.mjs"), "extra");
  assert.throws(() => inspect(dist), /ファイル/);
  rmSync(join(dist, "box.mjs"));
  const manifest = join(dist, "manifest.json");
  writeFileSync(manifest, Buffer.alloc(1024 * 1024 + 1));
  assert.throws(() => inspect(dist), /大きさ/);
  rmSync(manifest);
  symlinkSync(join(dir, "finance.json"), manifest);
  assert.throws(() => inspect(dist), /ファイル/);
});

test("空の宣言と別の場所の入口", async (t) => {
  const dir = fixture(t);
  const out = join(dir, "../linked");
  const read = () => readFileSync(join(out, "dist/server.mjs"), "utf8");
  const saved = process.env.OWN_DIR;
  t.after(() => {
    if (saved === undefined) delete process.env.OWN_DIR;
    else process.env.OWN_DIR = saved;
  });
  delete process.env.OWN_DIR;
  await link(join(dir, "../missing"), false, out);
  assert.equal(existsSync(join(out, "dist")), false);
  process.env.OWN_DIR = dir;
  await link(undefined, false, out);
  assert.match(read(), /defineOwn/);
  assert.doesNotMatch(
    read(),
    /Prisma|OWN_DATABASE_URL|@niho-finance\/db|NIHO_FINANCE_APP_DATABASE_URL/,
  );
  assert.equal(existsSync(join(out, "server.ts")), false);
  assert.match(readFileSync(join(out, "contract.ts"), "utf8"), /import type own/);
});
test("読み込みの形とリンクを検査する", async (t) => {
  const dir = fixture(t);
  const file = join(dir, "server.ts");
  writeFileSync(join(dir, "module.ts"), 'export * from "#finance/server"');
  writeFileSync(
    file,
    'import "./module"; import {z} from "zod"; import type {ReactNode} from "react"; import {defineOwn} from "#finance/server";export default defineOwn({})',
  );
  await link(dir, true);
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
    await assert.rejects(link(dir, true), code);
  }
  writeFileSync(file, "");
  for (const forbidden of ["package.json", "node_modules"]) {
    const path = join(dir, forbidden);
    mkdirSync(path);
    await assert.rejects(link(dir, true), new RegExp(forbidden));
    rmSync(path, { recursive: true });
  }
  symlinkSync(join(dir, ".."), join(dir, "outside"));
  await assert.rejects(link(dir, true), /outside/);
});
test("番号を移行の前に検査する", async (t) => {
  const dir = fixture(t);
  writeFileSync(join(dir, "finance.json"), '{"contract":1,"version":"private"}');
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "packages/db/scripts/own-migrate.mjs", "--check"],
    { env: { ...process.env, OWN_DIR: dir }, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^own: finance.json .* 2 が必要です$/m);
});
test("古い移行を拒否する", async (t) => {
  const dir = fixture(t);
  mkdirSync(join(dir, "migrations"));
  await assert.rejects(link(dir, true), /tables/);
});
test("画面と宣言の過不足、間接のサーバー読み込みを拒否する", async (t) => {
  const dir = fixture(t);
  const web = join(dir, "web.tsx");
  writeFileSync(
    join(dir, "server.ts"),
    'import {defineOwn} from "#finance/server";export default defineOwn({pages:[{path:"/visits",title:"訪問"}],cards:[{on:"partner",title:"訪問"}]})',
  );
  await assert.rejects(link(dir, true), /web.tsx/);
  for (const declaration of [
    'pages:{"/visits":P}',
    'pages:{"/visits":P,"/extra":P},cards:{partner:C}',
    "cards:{partner:C}",
  ]) {
    writeFileSync(web, "export default defineOwnWeb({" + declaration + "})");
    await assert.rejects(link(dir, true), /web.tsx/);
  }
  writeFileSync(
    web,
    'import "./shared"; export default defineOwnWeb({pages:{"/visits":P},cards:{partner:C}})',
  );
  writeFileSync(join(dir, "shared.ts"), 'export {default} from "./server"');
  await assert.rejects(link(dir, true), /server in web/);
  writeFileSync(join(dir, "shared.ts"), 'import "#finance/server"');
  await assert.rejects(link(dir, true), /server in web/);
  writeFileSync(join(dir, "shared.ts"), 'import "#finance/web"');
  if (existsSync(join(import.meta.dirname, "../../app/(app)/settings/partners/[id]/page.tsx"))) {
    await link(dir, true);
  } else {
    const missing = /partner の詳細画面がありません/;
    await assert.rejects(link(dir, true), missing);
    writeFileSync(join(dir, "server.ts"), "export default defineOwn({items:{partner:[]}})");
    rmSync(web);
    await assert.rejects(link(dir, true), missing);
  }
});
test("クライアントの束にサーバー専用の文字列が出たら断る", async (t) => {
  const dir = fixture(t);
  const chunk = join(dir, "client.js");
  writeFileSync(chunk, "visits");
  checkBundle(dir);
  for (const marker of ["OWN_DATABASE_URL", "@niho-finance/db", "Invalid own API declaration"]) {
    writeFileSync(chunk, marker);
    assert.throws(() => checkBundle(dir), /server code/);
  }
});
test("画面のサーバーに会社の処理が入ったら断る", (t) => {
  const dir = fixture(t);
  const chunk = join(dir, "app.js");
  writeFileSync(chunk, "own/manifest.json");
  checkServer(dir);
  for (const marker of [
    "apps/web/own/server.ts",
    "apps/web/own/web.tsx",
    "apps/web/.own/web.tsx",
    "apps/web/.own/dist/server.mjs",
    "#finance/server",
  ]) {
    writeFileSync(chunk, marker);
    assert.throws(() => checkServer(dir), /company code/);
  }
});
