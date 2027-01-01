import { checkContract } from "./lib/own/contract";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { checkEmbedOrigins } = await import("./lib/embed");
  const { appEnv } = await import("./lib/env");
  const { privateHosts } = await import("./lib/jobs/webhook-transport");
  checkEmbedOrigins(appEnv());
  privateHosts();
  const entry = await import("./.own/server");
  if ("manifest" in entry) {
    checkContract(entry.manifest);
    if (process.env.NEXT_PHASE !== "phase-production-build") {
      const { registerOwnChanges } = await import("./lib/own/register");
      await registerOwnChanges();
    }
  }
}
