import { spawn } from "node:child_process";
import { mkdirSync, readlinkSync, realpathSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const url = "http://127.0.0.1:8080";
const api = process.env.SERVICE === "api";
const scheduled = !api && process.env.NIHO_FINANCE_SELF_HOSTED_TICK === "1";

export async function tick(token, request = fetch) {
  try {
    const response = await request(url + "/api/jobs/tick", {
      method: "POST",
      headers: { authorization: "Bearer " + token },
      signal: AbortSignal.timeout(240_000),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error();
    return true;
  } catch {
    console.error("定期処理に失敗しました。次の時刻に再試行します");
    return false;
  }
}

async function serve() {
  const current = () => readlinkSync("/releases/current");
  const release = current();
  const own = () => {
    try {
      return readlinkSync("/own/current");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return null;
    }
  };
  const company = api ? null : own();
  if (!api) {
    // Next opens both paths at startup, even with telemetry disabled.
    mkdirSync("/tmp/next-cache", { recursive: true });
    mkdirSync("/tmp/next-preferences", { recursive: true });
  }
  const child = spawn(process.execPath, [api ? "apps/api/server.mjs" : "apps/web/server.js"], {
    cwd: "/releases/" + release,
    stdio: "inherit",
  });
  const stop = () => child.kill("SIGTERM");
  process.on("SIGTERM", stop);
  child.on("exit", (code) => process.exit(code ?? 0));
  setInterval(() => {
    if (current() !== release || (!api && own() !== company)) stop();
  }, 1000);
  if (scheduled) {
    while (true) {
      await sleep(300_000 - (Date.now() % 300_000));
      await tick(process.env.NIHO_FINANCE_JOB_TOKEN);
    }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  if (process.argv[2] === "health") {
    const response = await fetch(url + "/api/health");
    const result = await response.json();
    if (!response.ok || !result.ok || (!api && !result.db)) process.exitCode = 1;
  } else await serve();
}
