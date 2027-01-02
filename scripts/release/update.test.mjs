import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { load as yaml } from "js-yaml";
import { initial, load, save } from "../features/template/update/state.mjs";
import { files, registry } from "../features/template/update/format.mjs";
import { base, managedCompose } from "./package.mjs";

const tools = resolve("scripts/features/template/update");
const target = {
  version: "1.0.1",
  bundle: { image: "a".repeat(64), sha256: "b".repeat(64), size: 512 },
  migration: false,
};
const previous = { ...target, version: "1.0.0" };
const seen = {
  clock: 1,
  keys: { serial: 1, hash: "c".repeat(64) },
  releases: { serial: 1, hash: "d".repeat(64) },
};
const backup = "20270101-010203-before-123.dump";
const fixture = String.raw`
source "$tools/update.sh"
exec 3>&2 2>/dev/null
checkpoint() {
 echo "$1" >> "$root/log"
 if [[ $kill == "$1" ]]; then kill -KILL "$$"; fi
}
state() { node "$tools/state.mjs" "$root/state" "$@"; }
fetch_file() { echo "get:$1" >> "$root/log"; echo fixture; }
verify() {
 case $1 in
 keys|catalog) echo "$seen" ;;
 select) echo "1.0.1 $digest $plan" ;;
 staged) cat "$root/tar" ;;
 active) echo "active" >> "$root/log" ;;
 esac
}
space() { echo space >> "$root/log"; }
sync() { :; }
docker() {
 case $1 in
 pull) echo pull >> "$root/log"; [[ $failure != pull ]] ;;
 inspect) echo "app node@sha256:$digest sha256:$digest" ;;
 image) echo "sha256:$digest" ;;
 esac
}
compose() {
 local ver=$1
 shift
 case "$*" in
 "config --services") echo app ;;
 "ps -q") echo container ;;
 *"config --images") echo "node@sha256:$digest" ;;
 *"snapshot") echo snapshot >> "$root/log"; [[ $failure != snapshot ]] || return 1; echo "控え $dump" ;;
 *"migrate /backup.sh"*)
 echo "switch:$ver" >> "$root/log"
 echo "$ver" > "$root/active"
 if [[ $ver == 1.0.1 && $failure == migrate ]]; then echo "private-setting" >&2; return 1; fi ;;
 "exec -T app"*) echo "health:$ver" >> "$root/log"; [[ $ver != 1.0.1 || $failure != health ]] ;;
 *"restore "*) echo "restore:$ver" >> "$root/log" ;;
 esac
}
update "$@"
`;
function run(t, migration = false) {
  const root = mkdtempSync(join(tmpdir(), "update-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const read = (name) => readFileSync(join(root, name), "utf8").trim();
  const env = {
    ...process.env,
    root,
    company: root,
    tools,
    kill: "",
    failure: "",
    plan: JSON.stringify({ ...target, migration }),
    digest: target.bundle.sha256,
    dump: backup,
    seen: JSON.stringify(seen),
  };
  for (const dir of ["state", "releases/1.0.0"]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(
    join(root, "releases/1.0.0/compose.yaml"),
    'x-runtime:\n  image: "node@sha256:' + env.digest + '"\n',
  );
  writeFileSync(join(root, "active"), previous.version);
  writeFileSync(join(root, ".env"), "private-setting");
  writeFileSync(join(root, "log"), "");
  save(join(root, "state"), { ...initial("attendance", "amd64"), seen, current: previous });
  for (const file of files.slice(1)) writeFileSync(join(root, "releases/1.0.0", file), "fixture");
  const tar = spawnSync("tar", ["-cf", "tar", "-C", "releases/1.0.0", ...files], {
    cwd: root,
  });
  assert.equal(tar.status, 0);
  const invoke = (args = [], options = {}, input = "") => {
    const output = spawnSync("bash", ["-c", fixture, "update", ...args], {
      env: { ...env, ...options },
      input,
      encoding: "utf8",
    });
    assert.doesNotMatch(output.stderr, /private-setting/);
    return output;
  };
  return {
    invoke,
    active: () => read("active"),
    log: () => read("log").split("\n"),
    state: () => load(join(root, "state")),
  };
}

test("確認だけでは控えや切り替えを行わない", (t) => {
  const f = run(t);
  const result = f.invoke(["--check"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.active(), previous.version);
  assert.equal(f.state().current.version, previous.version);
  assert.ok(!f.log().includes("pull"));
  assert.ok(!f.log().includes("snapshot"));
});
test("確認、取得、控え、切り替え、起動確認の順で確定する", (t) => {
  const f = run(t);
  const result = f.invoke();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    f.log().filter((line) => !line.startsWith("get:")),
    [
      "verified",
      "active",
      "space",
      "checked",
      "pull",
      "pulled",
      "snapshot",
      "backed-up",
      "recorded",
      "switch:1.0.1",
      "switched",
      "health:1.0.1",
      "healthy",
      "committed",
    ],
  );
  assert.deepEqual(f.state().previous, previous);
  assert.deepEqual(f.state().current, target);
});
for (const failure of ["pull", "snapshot", "migrate", "health"])
  test(failure + " 失敗時に前の版を保つ", (t) => {
    const f = run(t);
    assert.equal(f.invoke([], { failure }).status, 1);
    assert.equal(f.active(), previous.version);
    assert.equal(f.state().pending, null);
    if (["migrate", "health"].includes(failure))
      assert.deepEqual(f.log().slice(-2), ["switch:1.0.0", "health:1.0.0"]);
  });
for (const kill of [
  "verified",
  "checked",
  "pulled",
  "backed-up",
  "recorded",
  "switched",
  "healthy",
  "committed",
])
  test(kill + " で SIGKILL 後に復旧する", (t) => {
    const f = run(t);
    const result = f.invoke([], { kill });
    assert.equal(result.signal, "SIGKILL", result.stderr);
    const pending = f.state().pending;
    const next = f.invoke();
    if (pending) {
      assert.equal(next.status, 1);
      assert.equal(f.active(), previous.version);
      assert.deepEqual(f.log().slice(-2), ["switch:1.0.0", "health:1.0.0"]);
    } else {
      assert.equal(next.status, 0, next.stderr);
      assert.equal(f.active(), target.version);
    }
    assert.equal(f.state().pending, null);
    assert.equal(f.state().current.version, f.active());
  });
test("移行後の復旧は控えを示し、管理者が選んだときだけ復元する", (t) => {
  const f = run(t, true);
  const first = f.invoke([], { failure: "health" });
  assert.equal(first.status, 1);
  assert.match(first.stderr, new RegExp(backup));
  assert.ok(!f.log().includes("restore:1.0.0"));
  assert.ok(f.state().pending);
  assert.equal(f.invoke(["--check"]).status, 1);
  assert.equal(f.invoke([], {}, "復元\n").status, 1);
  assert.ok(f.log().includes("restore:1.0.0"));
  assert.equal(f.active(), previous.version);
});

function tool(t, script) {
  const root = mkdtempSync(join(tmpdir(), "update-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "releases/1.0.0"), { recursive: true });
  const call = (env = {}) =>
    spawnSync("bash", ["-c", 'source "$tools/update.sh"\nexec 3>&2\n' + script], {
      env: { ...process.env, root, tools, ...env },
      encoding: "utf8",
    });
  return { root, call };
}
test("動いているイメージを、署名した構成のサービスごとの指定と照らす", (t) => {
  const pins = Object.fromEntries(
    base.map((ref, i) => [
      ref,
      registry + "-" + ref.split(":")[0].split("/").at(-1) + "@sha256:" + String(i).repeat(64),
    ]),
  );
  const config = managedCompose(
    readFileSync("scripts/features/template/compose.yaml", "utf8").replaceAll(
      "@IMAGE@",
      "niho-finance-attendance:1.0.0",
    ),
    "attendance",
    "a".repeat(64),
    pins,
  );
  const { services } = yaml(config);
  const names = ["app", "own", "api", "backup", "offsite", "proxy", "cloudflared", "db"];
  const { root, call } = tool(
    t,
    String.raw`
compose() { case "$*" in *--services) echo "$names" ;; *"ps -q") echo "$active" ;; esac; }
docker() {
 local last
 for last in "$@"; do :; done
 if [[ $1 == image ]]; then echo "id:$last"; else
  last=$(grep "^$last " "$root/images")
  echo "$last id:$([[ $last == "$stale "* ]] && echo old || echo "$(cut -d' ' -f2 <<< "$last")")"
 fi
}
running 1.0.0`,
  );
  writeFileSync(join(root, "releases/1.0.0/compose.yaml"), config);
  const images = names.map((name) => name + " " + services[name].image);
  const check = (env = {}, list = images) => {
    writeFileSync(join(root, "images"), list.join("\n") + "\n");
    return call({ names: names.join("\n"), active: names.join("\n"), stale: "-", ...env }).status;
  };
  assert.equal(check(), 0);
  for (const name of names) {
    assert.notEqual(check({ active: names.filter((n) => n !== name).join("\n") }), 0, name);
    assert.notEqual(check({ stale: name }), 0, name);
    const other = services[services[name].image === services.app.image ? "db" : "app"].image;
    assert.notEqual(
      check(
        {},
        images.map((line) => (line.startsWith(name + " ") ? name + " " + other : line)),
      ),
      0,
      name,
    );
  }
});
test("使い終わった版だけを片付ける", (t) => {
  const { root, call } = tool(
    t,
    String.raw`
images() { case $1 in 1.0.0) echo "office:0"; echo "db:1" ;; *) echo "office:$1"; echo "db:1" ;; esac; }
docker() { echo "$*" >> "$root/log"; return 1; }
prune 1.0.2 1.0.1`,
  );
  for (const version of ["1.0.1", "1.0.2"]) mkdirSync(join(root, "releases", version));
  assert.equal(call().status, 0);
  assert.deepEqual(readdirSync(join(root, "releases")).sort(), ["1.0.1", "1.0.2"]);
  assert.equal(readFileSync(join(root, "log"), "utf8"), "image rm office:0\n");
});
