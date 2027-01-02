import { createPrivateKey, createPublicKey } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { api, gh, releaseInfo, upgrades } from "./check.mjs";
import { sets } from "./package.mjs";
import {
  catalog,
  contract,
  document,
  encode,
  fields,
  hash,
  publicKey,
  registry,
  repo,
  requireThat,
  sha,
  signature,
  verifyKeys,
  version,
} from "../features/template/update/format.mjs";
import { unpack } from "../features/template/update/verify.mjs";

// Every release carries the tar files of the versions it lists, and GitHub limits the files.
const kept = 20;
export const artifact = (set, arch) => "build-" + set + "-" + arch;

export function credentials(env, target, now) {
  requireThat(
    env.RELEASE_ALLOWED === target && env.GITHUB_REPOSITORY === repo && env.RELEASE_KEY,
    "approval",
  );
  const root = createPublicKey(Buffer.from(env.ROOT_PUBLIC, "base64"));
  const keys = Buffer.from(env.RELEASE_KEYS, "base64"),
    keysSig = Buffer.from(env.RELEASE_KEYS_SIG, "base64");
  const allowed = verifyKeys(root, keys, keysSig, now).keys;
  const key = createPrivateKey(env.RELEASE_KEY);
  requireThat(
    allowed.some((item) => publicKey(item).equals(publicKey(key))),
    "key",
  );
  return { root, keys, keysSig, key };
}

function attest(subject) {
  gh(
    "attestation",
    "verify",
    subject,
    "--repo",
    repo,
    "--signer-workflow",
    repo + "/.github/workflows/release.yml",
    "--signer-digest",
    process.env.GITHUB_SHA,
    "--source-digest",
    process.env.GITHUB_SHA,
    "--source-ref",
    process.env.GITHUB_REF,
    "--deny-self-hosted-runners",
  );
}

function builds(current) {
  // Newly published packages can still be private during the first release.
  const dir = mkdtempSync(process.env.RUNNER_TEMP + "/registry-");
  try {
    const auth = Buffer.from(process.env.GITHUB_ACTOR + ":" + process.env.GH_TOKEN).toString(
      "base64",
    );
    writeFileSync(dir + "/config.json", JSON.stringify({ auths: { "ghcr.io": { auth } } }), {
      mode: 0o600,
    });
    process.env.DOCKER_CONFIG = dir;
    return Object.fromEntries(
      sets.map((set) => [
        set,
        Object.fromEntries(["amd64", "arm64"].map((arch) => [arch, bundle(set, arch, current)])),
      ]),
    );
  } finally {
    delete process.env.DOCKER_CONFIG;
    rmSync(dir, { recursive: true, force: true });
  }
}

function bundle(set, arch, current) {
  const dir = "builds/" + artifact(set, arch);
  const path = dir + "/build.json";
  attest(path);
  const build = JSON.parse(readFileSync(path));
  fields(build, ["set", "arch", "version", "bundle"]);
  requireThat(
    build.set === set &&
      build.arch === arch &&
      build.version === current &&
      hash(build.bundle.image),
  );
  attest("oci://" + registry + "-" + set + "@sha256:" + build.bundle.image);
  const bytes = readFileSync(dir + "/config.tar");
  unpack(bytes, build, set);
  writeFileSync("assets/" + build.bundle.sha256 + ".tar", bytes);
  return build.bundle;
}
// An expired list still has to lead to the next one, so it is read as of its own date.
export const resume = (root, input) =>
  catalog(root, input, Date.parse(JSON.parse(input.releases).issued));
function previous(root) {
  const releases = api("releases?per_page=100").filter((r) => !r.draft && !r.prerelease);
  if (!releases.length) {
    requireThat(process.env.RELEASE_FIRST === "yes", "first");
    return { list: { serial: 0, releases: [] } };
  }
  const tag = api("releases/latest").tag_name;
  requireThat(tag.startsWith("v") && version(tag.slice(1)));
  const input = {};
  for (const name of ["keys", "releases"]) {
    for (const ext of ["json", "sig"]) {
      const file = name + "." + ext;
      gh("release", "download", tag, "--pattern", file, "--dir", "previous");
      input[name + (ext === "sig" ? "Sig" : "")] = readFileSync("previous/" + file);
    }
  }
  const result = resume(root, input);
  requireThat(result.list.releases.some((r) => "v" + r.version === tag));
  return { ...result, tag };
}
function plan(old) {
  const info = releaseInfo();
  const { GITHUB_REF, RELEASE_SECURITY } = process.env;
  requireThat(
    GITHUB_REF === "refs/tags/v" + info.version && ["yes", "no"].includes(RELEASE_SECURITY),
    "approval",
  );
  const versions = old.list.releases.map((r) => r.version);
  requireThat(!versions.includes(info.version), "duplicate");
  return {
    version: info.version,
    security: RELEASE_SECURITY === "yes",
    from: upgrades(versions, info.version),
    interface: contract,
    notes: info.notes,
  };
}

export function signed(old, releases, credentials, now) {
  const { keys, keysSig, key, root } = credentials;
  const list = encode(document(old.list.serial + 1, { releases }, now));
  const releasesSig = signature("releases", list, key);
  catalog(root, { keys, keysSig, releases: list, releasesSig }, now, old.seen);
  return {
    "keys.json": keys,
    "keys.sig": keysSig,
    "releases.json": list,
    "releases.sig": releasesSig,
  };
}
function save(files) {
  for (const [name, data] of Object.entries(files)) writeFileSync("assets/" + name, data);
  return Object.keys(files).map((name) => "assets/" + name);
}
function refresh(now) {
  requireThat(process.env.GITHUB_REF === "refs/heads/main", "approval");
  const creds = credentials(process.env, "refresh", now);
  const old = previous(creds.root);
  requireThat(old.tag);
  gh(
    "release",
    "upload",
    old.tag,
    ...save(signed(old, old.list.releases, creds, now)),
    "--clobber",
  );
}
function publish(mode, now) {
  const creds = credentials(process.env, releaseInfo().version, now);
  const old = previous(creds.root);
  const entry = plan(old);
  if (mode === "gate") return;
  gh("run", "download", process.env.GITHUB_RUN_ID, "--pattern", "build-*", "--dir", "builds");
  const retained = old.list.releases.slice(1 - kept);
  const tars = (list) => [
    ...new Set(
      list.flatMap((r) =>
        Object.values(r.sets).flatMap((s) => Object.values(s).map((b) => b.sha256)),
      ),
    ),
  ];
  for (const hash of tars(retained)) {
    const name = hash + ".tar";
    gh("release", "download", old.tag, "--pattern", name, "--dir", "assets");
    requireThat(sha(readFileSync("assets/" + name)) === hash);
  }
  const releases = [...retained, { ...entry, sets: builds(entry.version) }];
  const files = save(signed(old, releases, creds, now));
  const tag = "v" + entry.version;
  requireThat(api("commits/" + tag).sha === process.env.GITHUB_SHA);
  gh(
    "release",
    "create",
    tag,
    "--draft",
    "--verify-tag",
    "--notes",
    entry.notes,
    ...files,
    ...tars(releases).map((hash) => "assets/" + hash + ".tar"),
  );
  gh("release", "edit", tag, "--draft=false", "--latest");
}
if (process.argv[1] === import.meta.filename) {
  try {
    const mode = process.argv[2];
    requireThat(["gate", "publish", "refresh"].includes(mode));
    mkdirSync("assets");
    if (mode === "refresh") refresh(Date.now());
    else publish(mode, Date.now());
  } catch (error) {
    console.error(
      "公開の許可・鍵・証明・一覧・設定一式を確認してください。",
      error.reason ?? "GitHub",
    );
    process.exitCode = 1;
  }
}
