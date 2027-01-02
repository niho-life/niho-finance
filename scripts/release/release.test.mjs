import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { load as yaml } from "js-yaml";
import {
  catalog,
  checkTar,
  contract,
  day,
  document,
  encode,
  limits,
  publicKey,
  repo,
  select,
  selectAuto,
  sha,
  signature,
  verifyKeys,
} from "../features/template/update/format.mjs";
import { initial, load, save } from "../features/template/update/state.mjs";
import { destination, redirect } from "../features/template/update/fetch.mjs";
import { artifact, clearDraft, credentials, previous, resume, signed, upload } from "./publish.mjs";
import { checkJobs, releaseInfo, sources } from "./check.mjs";
import { offline } from "./keys.mjs";
import { managedCompose, sets } from "./package.mjs";
import { unpack } from "../features/template/update/verify.mjs";
import { execFileSync } from "node:child_process";

const now = Date.UTC(2027, 0, 3);
const root = generateKeyPairSync("ed25519"),
  release = generateKeyPairSync("ed25519");
const key = publicKey(release.publicKey).toString("base64");
const bundle = { image: "a".repeat(64), sha256: sha("archive"), size: 7 };
const entry = {
  version: "1.2.3",
  security: true,
  from: { "1.2.2": false },
  interface: contract,
  notes: "更新",
  sets: { attendance: { amd64: bundle, arm64: bundle } },
};
const keys = document(5, { keys: [key] }, now);
const releases = document(9, { releases: [entry] }, now);
function input(k = keys, r = releases) {
  const bytes = encode(k),
    list = encode(r);
  return {
    keys: bytes,
    keysSig: signature("keys", bytes, root.privateKey),
    releases: list,
    releasesSig: signature("releases", list, release.privateKey),
  };
}
const read = (files, clock = now, seen) => catalog(root.publicKey, files, clock, seen);
const rejects = (reason, fn) => assert.throws(fn, { reason });

test("用途と署名したバイト列を照合してから読む", () => {
  const good = input();
  assert.deepEqual(read(good).list, releases);
  for (const change of [
    { keysSig: signature("keys", good.keys, release.privateKey) },
    { releasesSig: signature("releases", good.releases, root.privateKey) },
    { releasesSig: signature("keys", good.releases, release.privateKey) },
    { keysSig: signature("releases", good.keys, root.privateKey) },
    { releases: Buffer.concat([good.releases, Buffer.from(" ")]) },
    { keys: Buffer.from("broken") },
    { keysSig: Buffer.concat([good.keysSig, Buffer.alloc(1)]) },
  ])
    rejects("signature", () => read({ ...good, ...change }));
  rejects("key", () =>
    read(input({ ...keys, keys: [publicKey(root.publicKey).toString("base64")] })),
  );
  for (const kind of ["keys", "releases"])
    rejects("size", () => read({ ...good, [kind]: Buffer.alloc(limits[kind] + 1) }));
});

test("両方の一覧の巻き戻しと同じ番号の変更を拒む", () => {
  const seen = read(input()).seen;
  for (const kind of ["keys", "releases"]) {
    const change = (value) => (kind === "keys" ? input(value) : input(keys, value));
    const doc = kind === "keys" ? keys : releases;
    rejects("rollback", () => read(change({ ...doc, serial: doc.serial - 1 }), now, seen));
    rejects("equivocation", () =>
      read(
        change({ ...doc, issued: "2027-01-02T00:00:00Z", expires: "2027-04-02T00:00:00Z" }),
        now,
        seen,
      ),
    );
  }
  rejects("clock", () => read(input(), now - 1, seen));
  rejects("expired", () => read(input(), now + 90 * day));
  rejects("expired", () =>
    read(input(keys, document(10, { releases: [entry] }, now + day)), now + 90 * day),
  );
  rejects("date", () => read(input({ ...keys, issued: "2027-02-30T00:00:00Z" })));
  rejects("date", () => read(input(keys, { ...releases, expires: "2027-04-04T00:00:00Z" })));
  rejects("duplicate", () => read(input(keys, { ...releases, releases: [entry, entry] })));
  for (const invalid of [
    { extra: 1 },
    { version: "1.2.03" },
    { version: "1.2" },
    { version: "../1.2.3" },
    { sets: { attendance: { amd64: bundle } } },
    { from: { "1.2.3": false } },
    { from: { "1.2.2": "no" } },
    { from: ["1.2.2"] },
    { security: "yes" },
  ])
    rejects("format", () =>
      read(input(keys, { ...releases, releases: [{ ...entry, ...invalid }] })),
    );
  rejects("format", () => read(input({ ...keys, serial: 0 })));
  rejects("format", () => read(input({ ...keys, extra: true })));
});

test("版の一覧が届かなくても確認した鍵の番号を保持する", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keys-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const newer = input({ ...keys, serial: 6 });
  const { seen } = verifyKeys(root.publicKey, newer.keys, newer.keysSig, now);
  save(dir, { ...initial("attendance", "amd64"), seen });
  rejects("rollback", () => read(input(), now, load(dir).seen));
  assert.deepEqual(read(newer, now, load(dir).seen).list, releases);
});

test("機能・更新元・つなぎ口・移行・設定一式を照らす", () => {
  const current = { version: "1.2.2", bundle, migration: false };
  const changed = { ...bundle, image: "b".repeat(64) };
  const other = { attendance: { amd64: changed, arm64: changed } };
  const pick = (row, set = "attendance") =>
    select({ releases: [row] }, set, "amd64", current, undefined);
  rejects("feature", () => pick(entry, "expenses"));
  rejects("interface", () => pick({ ...entry, interface: 1 }));
  rejects("version", () => pick({ ...entry, from: {} }));
  rejects("version", () => pick({ ...entry, from: { "1.2.1": false } }));
  rejects("equivocation", () => pick({ ...entry, version: "1.2.2", from: {}, sets: other }));
  assert.equal(pick(entry).migration, false);
  const list = {
    releases: [
      { ...entry, version: "1.2.6", sets: {} },
      { ...entry, version: "1.2.5", interface: 1 },
      { ...entry, version: "1.2.4", from: {} },
      entry,
      { ...entry, version: "1.2.10", from: { "1.2.2": true } },
    ],
  };
  const choose = (arg) => select(list, "attendance", "amd64", current, arg);
  assert.deepEqual(choose(), { version: "1.2.10", bundle, migration: true });
  rejects("feature", () => choose("1.2.6"));
  rejects("interface", () => choose("1.2.5"));
  rejects("version", () => choose("1.2.4"));
  list.releases.pop();
  assert.equal(choose().version, entry.version);
  list.releases.pop();
  rejects("feature", () => choose());
  assert.equal(pick({ ...entry, from: { "1.2.2": true } }).migration, true);
  rejects("hash", () => checkTar(Buffer.from("changed"), bundle));
  rejects("hash", () => checkTar(Buffer.from("archive"), { ...bundle, size: 6 }));
});

test("自動更新は安全・同じ系統・移行なし・同じつなぎ口がそろったときだけ選ぶ", () => {
  const current = { version: "1.2.2", bundle, migration: false };
  const state = { ...initial("attendance", "amd64"), current };
  for (const security of [false, true])
    for (const version of ["1.2.3", "1.3.0", "2.2.3"])
      for (const migration of [false, true, undefined])
        for (const number of [contract, contract + 1]) {
          const from = migration === undefined ? {} : { [current.version]: migration };
          const row = { ...entry, security, version, from, interface: number };
          const { target, blocked } = selectAuto({ releases: [row] }, state);
          const eligible =
            security && version === "1.2.3" && migration === false && number === contract;
          assert.equal(target?.version, eligible ? version : undefined);
          assert.equal(blocked?.version, security && !eligible ? version : undefined);
        }
  const choose = (row) => selectAuto({ releases: [{ ...entry, ...row }] }, state);
  for (const [change, reason] of [
    [{ version: "1.3.0" }, "series"],
    [{ from: {} }, "source"],
    [{ from: { "1.2.2": true } }, "migration"],
    [{ interface: 1 }, "interface"],
    [{ sets: { expenses: entry.sets.attendance } }, "feature"],
  ])
    assert.equal(choose(change).blocked.reason, reason);
  for (const version of ["1.2.1", "1.2.2"])
    assert.deepEqual(choose({ version }), { target: null, blocked: null });
  const list = {
    releases: [
      { ...entry, version: "1.2.9" },
      { ...entry, version: "1.2.11", security: false },
      { ...entry, version: "1.2.12", from: {} },
      { ...entry, version: "1.2.10" },
    ],
  };
  assert.deepEqual(selectAuto(list, state), {
    target: { version: "1.2.10", bundle, migration: false },
    blocked: { version: "1.2.12", reason: "source" },
  });
  assert.equal(selectAuto(list, { ...state, failed: "1.2.10" }).target, null);
});

test("記録の破損や消失で初期化しない", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "state-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = { ...initial("attendance", "amd64"), seen: read(input()).seen };
  save(dir, state);
  assert.deepEqual(load(dir), state);
  const path = join(dir, "state.json");
  const bytes = readFileSync(path, "utf8");
  for (const invalid of ["{", bytes.replace('serial":5', 'serial":1'), "{}"]) {
    writeFileSync(path, invalid);
    rejects("state", () => load(dir));
  }
  rmSync(path);
  rejects("state", () => load(dir));
});

test("公開の許可と鍵を検査し、再発行では版の中身を変えない", () => {
  const pem = root.publicKey.export({ format: "pem", type: "spki" });
  const files = input();
  const env = {
    GITHUB_REPOSITORY: repo,
    RELEASE_ALLOWED: entry.version,
    ROOT_PUBLIC: Buffer.from(pem).toString("base64"),
    RELEASE_KEYS: files.keys.toString("base64"),
    RELEASE_KEYS_SIG: files.keysSig.toString("base64"),
    RELEASE_KEY: release.privateKey.export({ type: "pkcs8", format: "pem" }),
  };
  for (const field of ["RELEASE_ALLOWED", "RELEASE_KEY"])
    rejects("approval", () => credentials({ ...env, [field]: "" }, entry.version, now));
  rejects("approval", () => credentials(env, "1.2.4", now));
  rejects("approval", () => credentials(env, "refresh", now));
  rejects("key", () =>
    credentials(
      { ...env, RELEASE_KEY: root.privateKey.export({ type: "pkcs8", format: "pem" }) },
      entry.version,
      now,
    ),
  );
  const prev = read(files);
  const creds = credentials({ ...env, RELEASE_ALLOWED: "refresh" }, "refresh", now);
  const updated = signed(prev, prev.list.releases, creds, now + day);
  const result = read(
    { ...files, releases: updated["releases.json"], releasesSig: updated["releases.sig"] },
    now + day,
    prev.seen,
  );
  assert.deepEqual(result.list.releases, releases.releases);
  assert.equal(result.list.serial, releases.serial + 1);

  const later = now + 100 * day;
  const yearly = input(document(5, { keys: [key] }, now, 365));
  rejects("expired", () => read(yearly, later));
  const renewed = signed(
    resume(root.publicKey, yearly),
    releases.releases,
    { ...creds, keys: yearly.keys, keysSig: yearly.keysSig },
    later,
  );
  assert.equal(JSON.parse(renewed["releases.json"]).serial, releases.serial + 1);
  rejects("signature", () =>
    resume(root.publicKey, {
      ...yearly,
      releasesSig: signature("keys", yearly.releases, creds.key),
    }),
  );
});

test("一覧の上書きで止まっても、最大の通し番号の一式から出し直す", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "catalog-"));
  const cwd = process.cwd();
  t.after(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  mkdirSync("assets");
  mkdirSync("previous");
  const tag = "v" + entry.version;
  const creds = { ...input(), root: root.publicKey, key: release.privateKey };
  const old = read(input());
  const files = signed(old, releases.releases, creds, now + day);
  const calls = [];
  assert.throws(() =>
    upload(tag, files, (...args) => {
      calls.push(args);
      if (calls.length === 2) throw new Error("upload");
    }),
  );
  assert.deepEqual(calls, [
    ["release", "upload", tag, "assets/catalog-10.json", "--clobber"],
    ["release", "upload", tag, ...Object.keys(files).map((name) => "assets/" + name), "--clobber"],
  ]);
  const assets = ["catalog-9.json", "catalog-10.json", "keys.json", "releases.sig"].map((name) => ({
    name,
    state: "uploaded",
  }));
  const next = previous(
    root.publicKey,
    [{ tag_name: tag }],
    () => ({ tag_name: tag, assets }),
    (...args) => {
      assert.deepEqual(args, [
        "release",
        "download",
        tag,
        "--pattern",
        "catalog-10.json",
        "--dir",
        "previous",
      ]);
      writeFileSync("previous/catalog-10.json", readFileSync("assets/catalog-10.json"));
    },
  );
  assert.equal(next.list.serial, 10);
  assert.equal(
    JSON.parse(signed(next, next.list.releases, creds, now + 2 * day)["releases.json"]).serial,
    11,
  );
});

test("同じ札の下書きだけを消す", () => {
  const draft = { tag_name: "v1.2.3", draft: true, id: 1 };
  const calls = [];
  const remove = (...args) => calls.push(args);
  clearDraft(draft.tag_name, [draft, { ...draft, tag_name: "v1.2.4", id: 2 }], remove);
  rejects("duplicate", () => clearDraft(draft.tag_name, [{ ...draft, draft: false }], remove));
  assert.deepEqual(calls, [["api", "--method", "DELETE", "repos/" + repo + "/releases/1"]]);
});

test("更新元は、当てた移行がそのまま残る版だけにする", () => {
  const next = new Map(Object.entries({ first: "1", second: "2", third: "3" }));
  const old = {
    "1.1.0": { first: "1", second: "2" },
    "1.2.0": { first: "1", second: "2", third: "3" },
    "1.2.1": { first: "1", second: "changed" },
    "1.2.2": { first: "1", other: "4" },
    "1.3.0": { first: "1" },
  };
  const load = (v) => new Map(Object.entries(old[v]));
  assert.deepEqual(sources(Object.keys(old), "1.2.3", next, load), {
    "1.1.0": true,
    "1.2.0": false,
  });
  assert.deepEqual(sources([], "1.2.3", next, load), {});
  rejects("version", () => sources(["1.2.1"], "1.2.3", next, load));
});

test("つなぎ口の番号は専用の宣言と同じにする", () => {
  const source = readFileSync("apps/web/lib/own/contract.ts", "utf8");
  assert.ok(source.includes("contract: z.literal(" + contract + ")"));
});

test("根の鍵の権限を確認し、署名だけを書き出す", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "offline-"));
  const cwd = process.cwd();
  t.after(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  writeFileSync("root.key", root.privateKey.export({ format: "pem", type: "pkcs8" }), {
    mode: 0o600,
  });
  writeFileSync("release.pem", release.publicKey.export({ format: "pem", type: "spki" }));
  chmodSync("root.key", 0o644);
  rejects("permissions", () => offline(1, ["release.pem"]));
  chmodSync("root.key", 0o600);
  assert.equal(offline(1, ["release.pem"]), sha(readFileSync("root.pem")));
  assert.equal(readFileSync("keys.sig").length, 64);
});

test("取得先を GitHub の配布経路に限る", () => {
  const name = "keys.json";
  assert.equal(destination(name), limits.keys);
  assert.throws(() => destination("../keys.json"));
  for (const url of [
    "https://github.com/example/releases/download/v1.2.3/keys.json",
    "https://github.com.example.org/",
    "http://github.com/",
    "https://release-assets.githubusercontent.com/other",
    "https://github.com/" + repo + "/releases/download/v1.2.3/keys.json?company=1",
  ])
    assert.throws(() => redirect(url, name));
  assert.equal(
    redirect("https://github.com/" + repo + "/releases/download/v1.2.3/keys.json", name).hostname,
    "github.com",
  );
});

test("公開用の構成は会社の設定と署名したファイルだけを使う", (t) => {
  const source = readFileSync("scripts/features/template/compose.yaml", "utf8").replaceAll(
    "@IMAGE@",
    "niho-finance-attendance:1.2.3",
  );
  const pins = Object.fromEntries(
    ["postgres:16", "node:22-bookworm-slim", "caddy:2", "cloudflare/cloudflared:2026.12.2"].map(
      (ref) => [
        ref,
        "ghcr.io/" + repo + "-" + ref.split(":")[0].split("/").at(-1) + "@sha256:" + bundle.image,
      ],
    ),
  );
  const config = managedCompose(source, "attendance", bundle.image, pins);
  const { services } = yaml(config);
  assert.equal(services.app.environment.NIHO_FINANCE_MANAGED_UPDATE, "1");
  const dir = mkdtempSync(join(tmpdir(), "package-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "compose.yaml"), config);
  const files = ["compose.yaml", "Caddyfile", "setup.mjs", "backup.sh", "jobs.mjs"];
  for (const file of files.slice(1)) writeFileSync(join(dir, file), "fixture");
  const bytes = execFileSync("tar", ["--format=ustar", "-cf", "-", ...files], { cwd: dir });
  const record = { bundle: { image: bundle.image, sha256: sha(bytes), size: bytes.length } };
  assert.deepEqual([...unpack(bytes, record, "attendance").keys()], files);
  rejects("image", () => unpack(bytes, record, "expenses"));
  rejects("image", () =>
    unpack(bytes, { bundle: { ...record.bundle, image: "c".repeat(64) } }, "attendance"),
  );
  bytes[0] = 0;
  rejects("hash", () => unpack(bytes, record, "attendance"));
  rejects("tar", () =>
    unpack(bytes, { bundle: { ...record.bundle, sha256: sha(bytes) } }, "attendance"),
  );
  for (const service of Object.values(services)) {
    assert.match(service.image, /@sha256:[a-f0-9]{64}$/);
    assert.equal(service.build, undefined);
    for (const mount of service.volumes ?? [])
      if (mount.startsWith("."))
        assert.match(mount, /^\.(:|\/(certs|own-dist|apps\/web\/own|backups|\.caddy):)/);
  }
  assert.ok(
    services.setup.volumes.some((path) => path.startsWith("$" + "{NIHO_CONFIG}/setup.mjs:")),
  );
  assert.ok(
    services.proxy.volumes.some((path) => path.startsWith("$" + "{NIHO_CONFIG}/Caddyfile:")),
  );
  assert.ok(
    services.restore.volumes.some((path) => path.startsWith("$" + "{NIHO_CONFIG}/backup.sh:")),
  );
});

test("workflow の構文・公開前の停止・署名の隔離・必須の検査", () => {
  for (const file of ["release", "refresh-releases"]) {
    const workflow = yaml(readFileSync(".github/workflows/" + file + ".yml", "utf8"));
    assert.deepEqual(workflow.permissions, {});
    for (const job of Object.values(workflow.jobs)) {
      for (const step of job.steps) if (step.uses) assert.match(step.uses, /@[a-f0-9]{40}$/);
    }
    assert.equal(workflow.jobs.sign.environment, "release");
    assert.doesNotMatch(JSON.stringify(workflow.jobs.sign), /npm|uses|buildx/);
    if (file === "release") {
      for (const job of ["base", "build"])
        assert.equal(workflow.jobs[job].steps.at(-1).with.overwrite, true);
      const upload = workflow.jobs.build.steps.at(-1).with.name;
      assert.equal(upload, artifact("$" + "{{ matrix.set }}", "$" + "{{ matrix.arch }}"));
      assert.deepEqual(workflow.on, { push: { tags: ["v*.*.*"] } });
      assert.deepEqual(workflow.jobs.build.needs, ["check", "gate", "base"]);
      assert.equal(workflow.jobs.base.needs, "gate");
      assert.equal(workflow.jobs.gate.environment, "release");
      assert.match(JSON.stringify(workflow.jobs.gate), /RELEASE_ALLOWED.*RELEASE_KEY/);
      assert.equal(sets.length, 7);
      assert.equal(sets.at(-1).split("-").length, 7);
    }
  }
  assert.ok(releaseInfo().version);
  const job = { head_sha: "abc", name: "test", conclusion: "success", status: "completed" };
  checkJobs([job], "abc", ["test"]);
  for (const change of [{ conclusion: "skipped" }, { head_sha: "def" }, { status: "in_progress" }])
    assert.throws(() => checkJobs([{ ...job, ...change }], "abc", ["test"]));
});
