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
publish() { node "$tools/state.mjs" "$root" publish "$@"; }
fetch_file() { echo "get:$1" >> "$root/log"; [[ $failure != fetch ]] || return 1; echo fixture; }
verify() {
 case $1 in
 keys|catalog)
 if [[ $1 == catalog && $failure == expired ]]; then echo expired >&2; return 1; fi
 echo "$seen" ;;
 select)
 node --input-type=module -e '
 import { plan } from "./scripts/features/template/update/verify.mjs";
 import { load } from "./scripts/features/template/update/state.mjs";
 console.log(plan({releases: JSON.parse(process.env.list)}, load(process.env.root + "/state"), process.argv[1]));
 ' -- "$2" ;;
 staged) cat "$root/tar" ;;
 active) echo "active" >> "$root/log" ;;
 esac
}
space() { echo space >> "$root/log"; }
sync() { :; }
docker() {
 case $1 in
 pull) echo pull >> "$root/log"; [[ $failure != pull ]] ;;
 inspect) echo "app node@sha256:$digest sha256:$digest $configHash" ;;
 image) echo "sha256:$digest" ;;
 esac
}
compose() {
 local ver=$1
 shift
 case "$*" in
 "config --services") echo app ;;
 "config --hash *") echo "app $digest" ;;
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
flock() { echo "lock:$*" >> "$root/log"; [[ $failure != busy ]]; }
lock update "$@"
update "$@"
`;
const release = (version, migration = false) => ({
  version,
  security: true,
  interface: 2,
  from: { "1.0.0": migration, "1.0.1": migration },
  sets: { attendance: { amd64: target.bundle } },
});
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
    list: JSON.stringify([release("1.0.1", migration)]),
    configHash: target.bundle.sha256,
    digest: target.bundle.sha256,
    dump: backup,
    seen: JSON.stringify(seen),
  };
  for (const dir of ["state", "backups", "releases/1.0.0"])
    mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, "backups/.lock"), "");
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
    result: () => JSON.parse(read("update.json")),
    overwrite: (body) => writeFileSync(join(root, "update.json"), body),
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
      "lock:-n 9",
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

test("自動更新で戻した版は再試行せず、次の版を当てる", (t) => {
  const f = run(t);
  const auto = (options) => f.invoke(["--auto"], options);
  assert.equal(auto({ failure: "health" }).status, 1);
  assert.equal(f.active(), previous.version);
  assert.equal(f.state().failed, target.version);
  assert.equal(f.result().reason, "rollback");
  assert.equal(f.result().unapplied, target.version);
  f.overwrite('{"version":"1.0.1","reason":null}');
  assert.equal(auto().status, 0);
  assert.equal(f.log().filter((line) => line === "snapshot").length, 1);
  assert.equal(f.result().reason, "rollback");
  assert.equal(auto({ list: JSON.stringify([release("1.0.1"), release("1.0.2")]) }).status, 0);
  assert.equal(f.active(), "1.0.2");
  const { checkedAt, appliedAt, failed } = f.state();
  assert.equal(failed, null);
  assert.ok(checkedAt && appliedAt);
  assert.deepEqual(f.result(), {
    version: "1.0.2",
    checkedAt,
    appliedAt,
    unapplied: null,
    reason: null,
  });
});
test("期限切れの一覧では最終確認日を進めず、失敗の種類を残す", (t) => {
  const f = run(t);
  assert.equal(f.invoke(["--check"]).status, 0);
  const checkedAt = f.state().checkedAt;
  assert.ok(checkedAt);
  const result = f.invoke(["--auto"], { failure: "expired" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /最新か確かめられません/);
  assert.equal(f.result().checkedAt, checkedAt);
  assert.equal(f.result().reason, "expired");
  assert.ok(!f.log().includes("pull"));
});
test("取りに行けない夜は前の結果を残す", (t) => {
  const f = run(t, true);
  assert.equal(f.invoke(["--auto"]).status, 0);
  const last = f.result();
  assert.equal(last.reason, "migration");
  assert.equal(f.invoke(["--auto"], { failure: "fetch" }).status, 1);
  assert.deepEqual(f.result(), last);
});
test("戻した版を手で指定して当てられる", (t) => {
  const f = run(t);
  assert.equal(f.invoke(["--auto"], { failure: "health" }).status, 1);
  assert.equal(f.invoke([target.version]).status, 0);
  assert.equal(f.state().failed, null);
  assert.equal(f.result().unapplied, null);
});
test("移行のある版は知らせ、構成の違いがあれば控えの前で止まる", (t) => {
  const f = run(t, true);
  assert.equal(f.invoke(["--auto"]).status, 0);
  assert.equal(f.result().reason, "migration");
  assert.equal(f.result().unapplied, target.version);
  for (const label of ["", "f".repeat(64)]) {
    assert.equal(
      f.invoke(["--auto"], { configHash: label, list: JSON.stringify([release("1.0.1")]) }).status,
      1,
    );
    assert.equal(f.result().reason, "configuration");
  }
  assert.ok(!f.log().includes("pull"));
  assert.ok(!f.log().includes("snapshot"));
});
for (const migration of [true, false]) {
  test("途中で停止した更新を自動で確認する（移行 " + migration + "）", (t) => {
    const f = run(t, migration);
    assert.equal(f.invoke([], { kill: "switched" }).signal, "SIGKILL");
    const result = f.invoke(["--auto"], {}, "復元\n");
    assert.equal(result.status, 1);
    assert.ok(!f.log().includes("restore:1.0.0"));
    assert.equal(f.result().reason, migration ? "interrupted" : "rollback");
    assert.equal(f.active(), migration ? target.version : previous.version);
    assert.equal(Boolean(f.state().pending), migration);
    assert.equal(f.state().failed, migration ? null : target.version);
  });
}
test("控えと手動更新と同じ鍵を使い、待ち切れない夜は次に回す", (t) => {
  const f = run(t);
  assert.equal(f.invoke(["--auto"], { failure: "busy" }).status, 1);
  assert.equal(f.invoke([], { failure: "busy" }).status, 1);
  assert.deepEqual(f.log(), ["lock:-w 1800 9", "lock:-n 9"]);
  assert.equal(f.state().checkedAt, null);
  assert.equal(f.invoke(["--auto"]).status, 0);
  assert.equal(f.active(), target.version);
});
test("画面への書き出しは実行用利用者の status だけに絞る", (t) => {
  const { call } = tool(
    t,
    String.raw`
stat() { echo 1000:1000; }
docker() { echo "$@"; }
node=fixture
company=$root
publish 1.0.1 - - - -`,
  );
  const result = call();
  assert.equal(result.status, 0);
  for (const option of [
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--user 1000:1000",
    "src=niho-office_documents,dst=/storage",
    "state.mjs /storage/status publish",
  ])
    assert.ok(result.stdout.includes(option));
  assert.doesNotMatch(result.stdout, /--env|\/state,|\/project|\.env/);
});
test("毎晩のタイマーは取り逃しを補い、更新の書き込み先を絞る", () => {
  const read = (name) => readFileSync(join(tools, "niho-office-update." + name), "utf8");
  assert.match(read("timer"), /OnCalendar=\*-\*-\* 17:00:00 UTC\nRandomizedDelaySec=119min/);
  assert.match(read("timer"), /Persistent=true/);
  assert.match(read("service"), /ExecStart=\/opt\/niho-office\/niho-office update --auto/);
  assert.match(read("service"), /ProtectSystem=strict\nReadWritePaths=\/opt\/niho-office\n/);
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
