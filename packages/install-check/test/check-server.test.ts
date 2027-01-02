import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseServerReport } from "../src/server-report";

const script = join(import.meta.dirname, "../server/check-server.sh");
const url = "https://app.example.org/private";
const issuer = "https://login.example.org";
let dir: string;

function mock(name: string, body: string) {
  writeFileSync(join(dir, name), "#!/bin/sh\n" + body + "\n", { mode: 0o755 });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "install-check-"));
  for (const name of ["awk", "grep", "tail", "tr"]) {
    symlinkSync(join("/usr/bin", name), join(dir, name));
  }
  mock(
    "uname",
    String.raw`
 case "$1" in
 -s) echo 'Linux"!' ;;
 -m) echo 'x86_64' ;;
 *) echo private-host ;;
 esac`,
  );
  mock(
    "df",
    String.raw`
 if [ "$2" != / ]; then
   [ "$2" = '/private-host/docker root' ] && [ "$BAD_DISK" != yes ] || exit 1
   blocks=52428801
 else
   blocks=10240
 fi
 echo 'Filesystem 1024-blocks Used Available Capacity Mounted on'
 echo "private-host 99999999 1 $blocks 12% /"`,
  );
  mock("timedatectl", 'echo "$CLOCK"');
  mock("systemctl", '[ "$1" = is-active ] && [ "$UPDATES" = yes ]');
  mock(
    "docker",
    String.raw`
 echo 'private-host 192.0.2.1 private-user' >&2
 case "$*" in
 'info')
 case "$DOCKER" in
 denied) echo 'Permission denied' >&2; exit 1 ;;
 failed) exit 1 ;;
 esac
 echo 'private-host' ;;
 'info --format {{.MemTotal}}') echo 4102029312 ;;
 'info --format {{.DockerRootDir}}') echo '/private-host/docker root' ;;
 'compose version --short') [ -n "$COMPOSE" ] || exit 1; echo "$COMPOSE" ;;
 *) exit 1 ;;
 esac`,
  );
  mock(
    "curl",
    String.raw`
 echo "private-host $*" >&2
 case "$*" in
 *"--max-time 10 --proto =https -sS"*) ;;
 *) exit 1 ;;
 esac
 case "$*" in
 *registry-1.docker.io/v2/) echo 401 ;;
 *registry.npmjs.org/-/ping) echo "$NPM" ;;
 *login.example.org/.well-known/openid-configuration)
   echo "$BODY"
   echo "$HTTP" ;;
 *app.example.org/private) exit "$URL_RESULT" ;;
 *) exit 1 ;;
 esac`,
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[] = [], env: Record<string, string> = {}, status = 0) {
  const result = spawnSync("/bin/sh", [script, ...args], {
    encoding: "utf8",
    env: {
      PATH: dir,
      CLOCK: "yes",
      UPDATES: "yes",
      DOCKER: "ok",
      COMPOSE: "v2.27.1",
      NPM: "200",
      HTTP: "200",
      BODY: '{"issuer":"https://login.example.org"}',
      URL_RESULT: "0",
      ...env,
    },
  });
  expect(result.status).toBe(status);
  expect(result.stdout + result.stderr).not.toMatch(
    /private-host|private-user|192\.0\.2\.1|example\.org/,
  );
  return result;
}

function diagnose(env: Record<string, string> = {}, args: string[] = []) {
  const result = run(args, env);
  expect(result.stderr).toBe("");
  expect(result.stdout).toMatch(/^[^\n]+\n$/);
  const parsed = parseServerReport(result.stdout);
  if (!parsed.ok) throw new Error("診断結果の形式が違います");
  return parsed.report;
}

it("Docker のメモリと保存先、HTTP 401、時計を読む", () => {
  expect(diagnose()).toMatchObject({
    os: "Linux",
    arch: "x86_64",
    docker: "ok",
    composeMajor: 2,
    memoryMiB: 3912,
    freeDiskMiB: 51200,
    clock: "synced",
    updates: "active",
    registry: "reachable",
    url: "not_checked",
    issuer: "not_checked",
  });
});
it("Docker がなければルートの空き容量を確認する", () => {
  unlinkSync(join(dir, "docker"));
  expect(diagnose()).toMatchObject({ docker: "missing", composeMajor: null, freeDiskMiB: 10 });
});
it("権限と応答の失敗を区別する", () => {
  expect(diagnose({ DOCKER: "denied" }).docker).toBe("denied");
  expect(diagnose({ DOCKER: "failed" }).docker).toBe("not_responding");
});
it("Compose の有無と版、保存先の失敗、時計の状態を確認する", () => {
  expect(diagnose({ COMPOSE: "", BAD_DISK: "yes", CLOCK: "no" })).toMatchObject({
    composeMajor: null,
    freeDiskMiB: 10,
    clock: "unsynced",
  });
  expect(diagnose({ COMPOSE: "1.0.0" }).composeMajor).toBe(1);
  unlinkSync(join(dir, "timedatectl"));
  expect(diagnose().clock).toBe("unknown");
  expect(diagnose({ UPDATES: "no" }).updates).toBe("unknown");
});
it("両方の配布先に届く必要がある", () => {
  expect(diagnose({ NPM: "000" }).registry).toBe("unreachable");
  unlinkSync(join(dir, "curl"));
  expect(diagnose().registry).toBe("unknown");
});
it.each([
  [0, "ok"],
  [6, "dns"],
  [35, "tls"],
  [51, "tls"],
  [58, "tls"],
  [60, "tls"],
  [77, "tls"],
  [28, "no_answer"],
])("curl の終了コード %s", (code, status) => {
  expect(diagnose({ URL_RESULT: String(code) }, ["--url", url]).url).toBe(status);
});
it("発行元は HTTP 200 と issuer の両方を確認する", () => {
  const args = ["--url", url, "--issuer", issuer + "/"];
  expect(diagnose({}, args)).toMatchObject({ url: "ok", issuer: "ok" });
  expect(diagnose({ HTTP: "302" }, args).issuer).toBe("failed");
  expect(diagnose({ BODY: "{}" }, args).issuer).toBe("failed");
});
it("使い方と引数のエラーを分け、指定内容を出さない", () => {
  expect(run(["--help"]).stdout).toContain("使い方");
  for (const args of [
    ["--url"],
    ["--url", "http://app.example.org"],
    ["--issuer", "ftp://login.example.org"],
    ["--other", url],
  ]) {
    const result = run(args, {}, 2);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toBe("");
  }
});
