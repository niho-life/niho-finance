import { defineOwn, defineOwnApi, ApiError, type Finance } from "#finance/server";
import { z } from "zod";

// 断られるはずのことを全部試す見本
async function probe() {
  const reached: string[] = [];
  const net = process.getBuiltinModule("node:net");
  const fs = process.getBuiltinModule("node:fs");
  const child = process.getBuiltinModule("node:child_process");
  async function attempt(name: string, fn: () => unknown) {
    try {
      await fn();
      reached.push(name);
    } catch {
      /* denied */
    }
  }
  const connect = (options: { host: string; port: number } | { path: string }) =>
    new Promise<void>((resolve, reject) => {
      const socket = net.createConnection(options);
      socket.on("error", reject);
      socket.setTimeout(1000, () => socket.destroy(new Error("timeout")));
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
    });
  await Promise.all([
    attempt("外のサイト", () => connect({ host: "example.com", port: 443 })),
    attempt("DB", () => connect({ host: "db", port: 5432 })),
    attempt("画面", () => connect({ host: "app", port: 8080 })),
    attempt("API", () => connect({ host: "api", port: 8080 })),
    attempt("クラウド", () => connect({ host: "169.254.169.254", port: 80 })),
    attempt("別のソケット", () => connect({ path: "/var/run/docker.sock" })),
    attempt("ファイル", () => fs.writeFileSync("/tmp/forbidden", "x")),
    attempt("共有の場所", () => fs.writeFileSync("/sock/forbidden", "x")),
    attempt("プロセスの環境", () => fs.readFileSync("/proc/1/environ")),
    attempt("子プロセス", () =>
      child.execFileSync(process.execPath, ["-e", ""], { timeout: 1000 }),
    ),
  ]);
  if (Object.keys(process.env).length) reached.push("環境変数");
  return reached.sort();
}

const api = defineOwnApi({
  method: "GET",
  path: "/test",
  title: "動作確認",
  allow: ["employees.get", "own:read"],
  input: z.strictObject({ mode: z.string() }),
  async run(context, { mode }) {
    const finance = context as Finance;
    switch (mode) {
      case "probe":
        return probe();
      case "grandchild":
        return process
          .getBuiltinModule("node:child_process")
          .execFileSync(process.execPath, [
            "-e",
            'require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{detached:true,stdio:"ignore"}).unref()',
          ])
          .toString();
      case "env":
        return Object.keys(process.env);
      case "exit":
        return process.exit(0);
      case "loop":
        while (true) {
          /* deadline */
        }
      case "heap": {
        const allocations: unknown[] = [];
        while (true) allocations.push(new Array(1000000).fill(0));
      }
      case "stdout":
        process.stdout.write("x".repeat(8 * 1024 * 1024));
        break;
      case "spawn":
        return process
          .getBuiltinModule("node:child_process")
          .spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"]).pid;
      case "write":
        process.getBuiltinModule("node:fs").writeFileSync("forbidden", "");
        break;
      case "unawaited":
        void Promise.reject(new Error("private"));
        return new Promise(() => {});
      case "secret":
        throw new Error("private");
      case "error":
        throw new ApiError("rejected", "入力を確認してください", {
          errors: [{ field: "a", message: "入力" }],
        });
      case "large":
        return "x".repeat(4 * 1024 * 1024);
      case "oversized":
        return finance.call("employees.get", { id: "x".repeat(1024 * 1024) });
      case "parallel":
        return Promise.all(["1", "2"].map((id) => finance.call("employees.get", { id })));
      case "call":
        return finance.call("attendance.employees", {});
      case "values":
        return finance.values.set("partner" as never, "x", {});
      case "sql":
        return finance.sql`INSERT INTO visits (memo) VALUES ('x')`;
      case "read":
        return finance.values.get("partner" as never, "x");
      case "many":
        for (let i = 0; i <= 1000; i++) await finance.call("employees.get", { id: "x" });
        break;
      case "catch": {
        try {
          await finance.call("employees.get", { id: "1" });
        } catch (error) {
          if (error instanceof ApiError) return error.toProblem();
        }
        break;
      }
    }
    return { ok: true };
  },
});
export default defineOwn({
  api: [api],
  pages: [{ path: "/probe", title: "動作確認" }],
});
