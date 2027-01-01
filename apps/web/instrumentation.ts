import { checkContract } from "./lib/own/contract";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { checkEmbedOrigins } = await import("./lib/embed");
  const { appEnv } = await import("./lib/env");
  checkEmbedOrigins(appEnv());
  const entry = await import("./.own/server");
  if ("manifest" in entry) {
    checkContract(entry.manifest);
    if (process.env.NEXT_PHASE !== "phase-production-build") {
      const { syncOwnChanges, getPrismaClient } = await import("@niho-finance/db");
      await syncOwnChanges(
        getPrismaClient(),
        (await import("./lib/own/declaration")).declaration.changes,
      );
    }
  }
}
