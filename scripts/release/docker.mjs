import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import {
  catalog,
  contract,
  document,
  encode,
  files,
  publicKey,
  sha,
  signature,
} from "../features/template/update/format.mjs";
import { load } from "../features/template/update/state.mjs";
import { managedCompose } from "./package.mjs";

// The nightly service has its own /tmp, so the installation must be somewhere else.
const root = mkdtempSync("/srv/release-ci-");
const units = ["service", "timer"].map((kind) => "niho-office-update." + kind);
const company = root + "/company",
  tools = root + "/tools",
  remote = root + "/remote";
const run = (name, args, opts = {}) =>
  execFileSync(name, args, { encoding: "utf8", ...opts }).trim();
const docker = (...args) => run("docker", args);
const registry = "localhost:5000/office";
const name = registry + "-attendance";
const src = resolve("dist/features/attendance");
const read = (file) => readFileSync(file, "utf8");
const rootKey = generateKeyPairSync("ed25519"),
  signer = generateKeyPairSync("ed25519");
const installed = root + "/installed";
const releases = [];
const now = Date.now();
const config = join(root, "config");
const write = (file, data) => writeFileSync(file, data);
function pin(ref) {
  docker("pull", ref);
  const image = registry + "-" + ref.split(":")[0].split("/").at(-1);
  docker("tag", ref, image + ":base");
  return image + "@sha256:" + push(image + ":base");
}
// The local image can carry the digest of an index, while only this platform is pushed.
function push(image) {
  return /digest: sha256:([a-f0-9]{64}) /.exec(docker("push", image))[1];
}
function build(tag, extra = "") {
  const image = name + ":" + tag;
  if (extra)
    run("docker", ["build", "--tag", image, "-"], {
      input: "FROM " + name + ":base\nUSER 0\n" + extra + "\nUSER 1000:1000\n",
    });
  else docker("tag", name + ":base", image);
  return push(image);
}
function add(version, image, pins, migration, security = false) {
  const yaml = managedCompose(read(src + "/compose.yaml"), "attendance", image, pins).replaceAll(
    "ghcr.io/niho-life/niho-office",
    registry,
  );
  write(config + "/compose.yaml", yaml);
  const bytes = execFileSync("tar", ["--format=ustar", "-cf", "-", ...files], { cwd: config });
  const bundle = { sha256: sha(bytes), size: bytes.length, image };
  write(remote + "/" + bundle.sha256 + ".tar", bytes);
  releases.push({
    version,
    security,
    from: Object.fromEntries(releases.map((r) => [r.version, migration])),
    interface: contract,
    notes: "試験",
    sets: { attendance: { amd64: bundle, arm64: bundle } },
  });
  const keys = encode(document(1, { keys: [publicKey(signer.publicKey).toString("base64")] }, now));
  const list = encode(document(releases.length, { releases }, now));
  const input = {
    keys,
    keysSig: signature("keys", keys, rootKey.privateKey),
    releases: list,
    releasesSig: signature("releases", list, signer.privateKey),
  };
  catalog(rootKey.publicKey, input, Date.now());
  for (const kind of ["keys", "releases"]) {
    write(remote + "/" + kind + ".json", input[kind]);
    write(remote + "/" + kind + ".sig", input[kind + "Sig"]);
  }
}
function update(expected, answer = "", install = false) {
  const args = install
    ? [tools + "/install.sh", company, "attendance", tools + "/root.pem", install]
    : [installed + "/niho-office", "update"];
  const result = spawnSync("bash", args, { input: answer, encoding: "utf8" });
  assert.equal(result.status, expected, result.stderr);
  if (expected) assert.match(result.stderr, /前の版に戻しました/);
  return current();
}
function current() {
  const state = load(installed + "/state");
  assert.equal(state.pending, null);
  const version = state.current.version;
  const container = docker(
    "ps",
    "-q",
    "--filter",
    "label=com.docker.compose.project=niho-office",
    "--filter",
    "label=com.docker.compose.service=app",
  );
  assert.ok(container);
  docker("exec", container, "node", "/releases/current/jobs.mjs", "health");
  return { version, current: docker("exec", container, "readlink", "/releases/current") };
}
try {
  chmodSync(root, 0o711);
  for (const dir of [company, remote, config]) mkdirSync(dir);
  cpSync("scripts/features/template/update", tools, { recursive: true });
  const format = tools + "/format.mjs";
  write(
    format,
    read(format).replace(
      'const registry = "ghcr.io/" + repo',
      'const registry = "' + registry + '"',
    ),
  );
  write(tools + "/root.pem", rootKey.publicKey.export({ type: "spki", format: "pem" }));
  // Keep the installation, registry and system checks local to the disposable runner.
  for (const file of ["install.sh", "update.sh", ...units]) {
    const path = tools + "/" + file;
    write(
      path,
      read(path)
        .replaceAll("/opt/niho-office", installed)
        .replaceAll("/usr/local/bin/niho-office", root + "/command")
        .replaceAll("ghcr.io/niho-life/niho-office-node", registry + "-node")
        .replace("timedatectl show -p NTPSynchronized --value", "echo yes")
        .replace(
          "systemctl is-active --quiet apt-daily-upgrade.timer dnf-automatic-install.timer",
          "true",
        )
        .replace('isolated "$node" node /tools/fetch.mjs "$1"', 'cat "' + remote + '/$1"'),
    );
  }
  write(company + "/compose.yaml", "invalid");
  write(company + "/Caddyfile", "invalid");
  write(company + "/backup.sh", "invalid");
  run("chown", ["-R", "1000:1000", company]);
  for (const file of files) cpSync(src + "/" + file, config + "/" + file);
  docker("run", "-d", "--name", "release-registry", "-p", "127.0.0.1:5000:5000", "registry:2");
  const pins = Object.fromEntries(
    ["node:22-bookworm-slim", "postgres:16", "caddy:2", "cloudflare/cloudflared:2026.12.2"].map(
      (ref) => [ref, pin(ref)],
    ),
  );
  docker("build", "-t", name + ":base", src);
  add("1.0.0", build("first"), pins, false);
  const digest = pins["node:22-bookworm-slim"].split("@sha256:")[1];
  const args = [tools + "/install.sh", company, "attendance", tools + "/root.pem", digest];
  const denied = spawnSync("bash", args, { input: "はい\n", encoding: "utf8" });
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /指紋が違います/);
  const fingerprint = sha(readFileSync(tools + "/root.pem"));
  mkdirSync(installed + ".new");
  const first = update(0, fingerprint + "\nlocal\nyes\n", digest);
  assert.equal(first.version, "1.0.0");
  assert.equal(read(installed + "/owner").trim(), "1000:1000");
  assert.equal(run("systemctl", ["is-enabled", units[1]]), "enabled");
  run("systemctl", ["stop", units[1]]);
  assert.match(read(company + "/.env"), /^FINANCE_UID='1000'$/m);
  const admin = (...args) => run("bash", [installed + "/niho-office", "compose", ...args]);
  const settings = read(company + "/.env");
  admin("run", "--rm", "-T", "setup", "--yes");
  assert.equal(read(company + "/.env"), settings);
  admin("up", "-d");
  add(
    "1.0.1",
    build("next", "RUN echo changed >/tmp/change && tar -rf /runtime.tar -C /tmp change"),
    pins,
    false,
  );
  const second = update(0);
  assert.equal(second.version, "1.0.1");
  assert.notEqual(second.current, first.current);
  const sql = (query) =>
    admin("exec", "-T", "backup", "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-c", query);
  const documentPath = "/storage/documents/restore-test";
  sql("CREATE TABLE restore_test (value text); INSERT INTO restore_test VALUES ('before')");
  admin("exec", "-T", "app", "sh", "-ec", "echo before > " + documentPath);
  add(
    "1.0.2",
    build(
      "bad",
      `RUN printf '%s\\n' 'set -eu' 'psql -X -v ON_ERROR_STOP=1 -c "UPDATE restore_test SET value = upper(value)"' ` +
        `'echo after > ${documentPath}' 'createdb niho_finance_restore' 'createdb niho_finance_old' ` +
        "'touch /backups/changed' 'exit 1' > /backup.sh",
    ),
    pins,
    true,
  );
  assert.deepEqual(update(1, "復元\n"), second);
  assert.ok(readdirSync(company + "/backups").includes("changed"));
  assert.equal(sql("SELECT value FROM restore_test"), "before");
  assert.equal(admin("exec", "-T", "app", "cat", documentPath), "before");
  assert.deepEqual(readdirSync(installed + "/releases").sort(), ["1.0.0", "1.0.1", "1.0.2"]);
  add("1.0.3", build("last"), pins, false);
  assert.equal(update(0).version, "1.0.3");
  assert.deepEqual(readdirSync(installed + "/releases").sort(), ["1.0.1", "1.0.3"]);
  add(
    "1.0.4",
    build("security", "RUN echo fixed >/tmp/fix && tar -rf /runtime.tar -C /tmp fix"),
    pins,
    false,
    true,
  );
  const night = spawnSync("systemctl", ["start", units[0]]);
  const log = run("journalctl", ["--unit", units[0], "--no-pager", "--output", "cat"]);
  assert.equal(night.status, 0, log);
  assert.equal(current().version, "1.0.4", log);
  const result = JSON.parse(admin("exec", "-T", "app", "cat", "/storage/status/update.json"));
  const { checkedAt, appliedAt } = load(installed + "/state");
  assert.deepEqual(result, {
    version: "1.0.4",
    checkedAt,
    appliedAt,
    unapplied: null,
    reason: null,
  });
  assert.equal(
    admin("exec", "-T", "app", "stat", "-c", "%u:%g", "/storage/status/update.json"),
    "1000:1000",
  );
} finally {
  const cleanup = (...args) => spawnSync("docker", args);
  cleanup(
    "compose",
    "--project-name",
    "niho-office",
    "--project-directory",
    company,
    "--env-file",
    company + "/.env",
    "-f",
    config + "/compose.yaml",
    "down",
    "-v",
    "--remove-orphans",
  );
  cleanup("rm", "-f", "release-registry");
  spawnSync("systemctl", ["disable", "--now", ...units]);
  for (const unit of units) rmSync("/etc/systemd/system/" + unit, { force: true });
  rmSync(root, { recursive: true, force: true });
}
