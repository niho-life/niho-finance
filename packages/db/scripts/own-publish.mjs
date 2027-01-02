import { createHash } from "node:crypto";
import {
  lstatSync,
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { validateManifest } from "../../../apps/web/lib/own/contract.ts";
import { requireDatabaseUrl } from "../src/env.ts";
import { migrate } from "./own-migrate.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const limits = { "manifest.json": 1, "server.mjs": 16, "box.mjs": 4 };
const invalid = "会社専用の部分のファイル・大きさ・宣言・番号・ハッシュを確認してください";
export function inspect(dir) {
  if (!lstatSync(dir).isDirectory() || readdirSync(dir).length !== Object.keys(limits).length)
    throw new Error(invalid);
  const files = {};
  for (const [name, mb] of Object.entries(limits)) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || !stat.size || stat.size > mb * 1024 * 1024) throw new Error(invalid);
    files[name] = readFileSync(path);
  }
  const manifest = validateManifest(JSON.parse(files["manifest.json"])).manifest;
  if (
    sha(files["server.mjs"]) !== manifest.serverSha256 ||
    sha(files["box.mjs"]) !== manifest.boxSha256
  )
    throw new Error("会社専用の処理のハッシュが一致しません");
  return { files, hash: sha(files["manifest.json"]) };
}

async function deactivate() {
  const client = new Client({ connectionString: requireDatabaseUrl() });
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('own.migration'))");
    await client.query("UPDATE public.own_release SET active=false WHERE active");
    await client.query("COMMIT");
  } finally {
    await client.end();
  }
}

function setPublishedModes(path, files) {
  chmodSync(path, 0o755);
  for (const name of Object.keys(files)) chmodSync(join(path, name), 0o444);
}

function publish(root, hash, files) {
  const temporary = mkdtempSync(join(root, "stage-"));
  try {
    for (const [name, bytes] of Object.entries(files))
      writeFileSync(join(temporary, name), bytes, { mode: 0o444 });
    const dest = join(root, hash);
    if (lstatSync(dest, { throwIfNoEntry: false })) {
      if (
        !lstatSync(dest).isDirectory() ||
        Object.entries(files).some(([name, bytes]) => {
          const file = join(dest, name);
          const stat = lstatSync(file);
          return !stat.isFile() || stat.size !== bytes.length || !readFileSync(file).equals(bytes);
        })
      )
        throw new Error("会社専用の部分の保存済みの版を確認してください");
      setPublishedModes(dest, files);
    } else {
      // The box has a different UID and reads this directory through a read-only mount.
      // backup.sh runs this with a private umask, which also applies to the mode of a new file.
      setPublishedModes(temporary, files);
      renameSync(temporary, dest);
    }
    const current = join(root, "current");
    const previous = lstatSync(current, { throwIfNoEntry: false }) ? readlinkSync(current) : null;
    const next = join(root, "next");
    rmSync(next, { force: true });
    symlinkSync(hash, next);
    renameSync(next, current);
    for (const entry of readdirSync(root, { withFileTypes: true }))
      if (entry.isDirectory() && ![hash, previous].includes(entry.name))
        rmSync(join(root, entry.name), { recursive: true, force: true });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export async function install(root, dir, source, mismatch = false) {
  let reason = invalid;
  try {
    if (mismatch) {
      reason =
        "会社専用の部分がイメージと異なります。docker compose up -d --build で作り直してください";
      throw new Error(reason);
    }
    if (!readdirSync(source).length && !lstatSync(dir, { throwIfNoEntry: false })) {
      await deactivate();
      rmSync(join(root, "current"), { force: true });
      return;
    }
    const { files, hash } = inspect(dir);
    reason = "会社専用の部分の表・給与の権限・接続設定を確認してください";
    await migrate(dir);
    reason = "会社専用の部分の保存先を確認してください";
    publish(root, hash, files);
  } catch (error) {
    if (error.message === "会社専用の処理のハッシュが一致しません") reason = error.message;
    if (error.message.startsWith("own: "))
      reason =
        "会社専用の部分の移行に失敗しました（" + error.message.slice(5).split("\n")[0] + "）";
    console.error(reason);
    await deactivate();
    rmSync(join(root, "current"), { force: true });
    publish(root, "error-" + sha(reason), { error: reason });
  }
}

if (process.argv[1] === import.meta.filename)
  await install(
    "/own",
    "/app/apps/web/.own/dist",
    "/app/apps/web/own",
    process.argv.includes("--mismatch"),
  );
