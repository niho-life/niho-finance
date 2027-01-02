export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { checkEmbedOrigins } = await import("./lib/embed");
  const { appEnv } = await import("./lib/env");
  const { privateHosts } = await import("./lib/jobs/webhook-transport");
  checkEmbedOrigins(appEnv());
  privateHosts();
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { initializeOwn, release } = await import("./lib/own/declaration");
  await initializeOwn();
  if (release()) {
    const { registerOwnChanges } = await import("./lib/own/register");
    await registerOwnChanges();
  }
}
