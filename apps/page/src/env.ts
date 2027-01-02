export function readEnv(env: NodeJS.ProcessEnv) {
  const { DATABASE_URL: databaseUrl, PORT: port = "8080" } = env;
  try {
    const url = new URL(databaseUrl ?? "");
    if (
      url.protocol !== "postgresql:" ||
      url.username !== "niho_finance_page" ||
      !/^\/niho_finance(?:_[a-z0-9_]+)?$/.test(url.pathname)
    )
      throw new Error();
  } catch {
    throw new Error("Invalid page database configuration");
  }
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error("Invalid port");
  return {
    databaseUrl,
    port: Number(port),
    host: env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1",
    onCloudRun: Boolean(env.K_SERVICE),
  };
}
