import { defineOwn, defineOwnApi, ApiError, type Finance } from "#finance/server";
import { z } from "zod";

const api = defineOwnApi({
  method: "GET",
  path: "/test",
  allow: ["partners.get", "own:read", "values:read:partner"],
  input: z.strictObject({ mode: z.string() }),
  async run(context, { mode }) {
    const finance = context as Finance;
    switch (mode) {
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
        return finance.call("partners.get", { id: "x".repeat(1024 * 1024) });
      case "parallel":
        return Promise.all(["1", "2"].map((id) => finance.call("partners.get", { id })));
      case "call":
        return finance.call("partners.list", {});
      case "values":
        return finance.values.set("partner" as never, "x", {});
      case "sql":
        return finance.sql`INSERT INTO visits (memo) VALUES ('x')`;
      case "read":
        return finance.values.get("partner" as never, "x");
      case "many":
        for (let i = 0; i <= 1000; i++) await finance.call("partners.get", { id: "x" });
        break;
      case "catch": {
        try {
          await finance.call("partners.get", { id: "1" });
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
  items: { partner: [{ key: "label", label: "区分", type: "text" }] },
});
