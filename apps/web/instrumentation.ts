export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { checkEmbedOrigins } = await import("./lib/embed");
    const { appEnv } = await import("./lib/env");
    checkEmbedOrigins(appEnv());
  }
}
