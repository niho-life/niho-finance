import { spawn } from "node:child_process";
import { existsSync, watch, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { link } from "./link.mjs";

const web = resolve(import.meta.dirname, "../..");
const source = resolve(web, "../..", process.env.OWN_DIR || "apps/web/own");
const dist = join(web, ".own/dist");
const socket =
  process.platform === "win32"
    ? "\\\\.\\pipe\\finance-own-" + process.pid
    : join(tmpdir(), "finance-own-" + process.pid + ".sock");
const env = { ...process.env };
let box;
let watcher;
let timer;
if (existsSync(join(source, "finance.json"))) {
  env.NIHO_FINANCE_OWN_DIR = dist;
  env.NIHO_FINANCE_OWN_SOCKET = socket;
  box = spawn(process.execPath, [join(dist, "box.mjs")], {
    env: { NIHO_FINANCE_OWN_SOCKET: socket, NODE_ENV: "development" },
    stdio: "inherit",
  });
  let building = false;
  let changed = false;
  async function refresh() {
    if (building) {
      changed = true;
      return;
    }
    building = true;
    try {
      await link(source);
    } catch {
      rmSync(join(dist, "manifest.json"), { force: true });
      console.error("own: 宣言を確認してください");
    } finally {
      building = false;
      if (changed) {
        changed = false;
        void refresh();
      }
    }
  }
  watcher = watch(source, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 75);
  });
}
const next = spawn(
  process.execPath,
  [createRequire(import.meta.url).resolve("next/dist/bin/next"), "dev", ...process.argv.slice(2)],
  { env, stdio: "inherit" },
);
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => next.kill(signal));
next.once("exit", (code) => {
  clearTimeout(timer);
  watcher?.close();
  box?.kill();
  process.exitCode = code ?? 1;
});
