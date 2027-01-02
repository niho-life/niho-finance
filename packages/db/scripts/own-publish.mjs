import {
  chmodSync,
  existsSync,
  lstatSync,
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
import { requireDatabaseUrl } from "../src/env.ts";
import { sourceHash } from "../../../apps/web/scripts/own/source.mjs";
import { migrate } from "./own-migrate.mjs";
import { inspect, invalid, Refused, sha } from "./own-version.mjs";

const rebuild =
  "会社専用の部分の変更はまだ使われていません。docker compose run --rm own-build と docker compose up -d を実行してください";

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

async function publish(root, hash, files, manifestHash) {
  const temporary = mkdtempSync(join(root, "stage-"));
  try {
    for (const [name, bytes] of Object.entries(files))
      writeFileSync(join(temporary, name), bytes, { mode: 0o444 });
    for (const [name, bytes] of Object.entries(files)) {
      if (sha(readFileSync(join(temporary, name))) !== sha(bytes)) throw new Refused(invalid);
    }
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
        throw new Refused("会社専用の部分の保存済みの版を確認してください");
    } else {
      // The box has a different UID and reads this directory through a read-only mount.
      // backup.sh runs this with a private umask, which also applies to the mode of a new file.
      chmodSync(temporary, 0o755);
      for (const name of Object.keys(files)) chmodSync(join(temporary, name), 0o444);
      renameSync(temporary, dest);
    }
    if (manifestHash) await migrate(dest);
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

/** The delivered version, or `null` when the company does not use its own part. */
function delivered(dist, source) {
  const exists = (path) => lstatSync(path, { throwIfNoEntry: false });
  const dir = join(dist, "current");
  if (!exists(dir)) {
    // own-build stopped while it was switching the folders.
    if (exists(join(dist, "previous"))) throw new Refused(rebuild);
    if (exists(source)?.isDirectory() && readdirSync(source).length) console.error(rebuild);
    return null;
  }
  const version = inspect(dir);
  if (!exists(source) || sourceHash(source) !== version.manifest.sourceSha256)
    throw new Refused(rebuild);
  return version;
}

function explain(error) {
  if (error instanceof Refused) return error.message;
  if (error.message.startsWith("own: "))
    return `会社専用の部分の移行に失敗しました（${error.message.slice(5).split("\n")[0]}）`;
  return "会社専用の部分の宣言・表・給与の権限・接続設定を確認してください";
}

// The box belongs to this release, so the folder of a version changes with either of them.
function use(root, { files, hash }, box) {
  return publish(root, hash + "-" + sha(box), { ...files, "box.mjs": box }, hash);
}

export async function keep(root, boxFile) {
  const current = join(root, "current");
  if (!existsSync(join(current, "manifest.json"))) return;
  await use(root, inspect(join(root, readlinkSync(current)), ["box.mjs"]), readFileSync(boxFile));
}

export async function install(root, dist, source, boxFile) {
  const current = join(root, "current");
  const problem = join(root, "problem");
  const box = readFileSync(boxFile);
  let reason;
  try {
    const version = delivered(dist, source);
    if (version) await use(root, version, box);
    else {
      await deactivate();
      rmSync(current, { force: true });
    }
    rmSync(problem, { force: true });
    return;
  } catch (error) {
    reason = explain(error);
    console.error(reason);
  }
  if (existsSync(join(current, "manifest.json"))) {
    try {
      // The version in use goes on, with the box of this release.
      await use(root, inspect(join(root, readlinkSync(current)), ["box.mjs"]), box);
      writeFileSync(problem, reason);
      return;
    } catch (error) {
      reason = explain(error);
      console.error(reason);
    }
  }
  await deactivate();
  await publish(root, "error-" + sha(reason), { error: reason });
}

if (process.argv[1] === import.meta.filename) {
  if (process.argv[2] === "keep") await keep("/own", "/app/box.mjs");
  else await install("/own", "/own-dist", "/source/own", "/app/box.mjs");
}
