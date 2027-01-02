import { assertNihoFinanceDatabase } from "@niho-finance/db";

export interface ApiEnv {
  databaseUrl: string;
  apiOrigin?: string;
  appUrl?: string;
  host: string;
  port: number;
  /** Requests come through the Cloud Run frontend (it sets K_SERVICE). */
  onCloudRun: boolean;
}

export function readEnv(env: NodeJS.ProcessEnv): ApiEnv {
  const { DATABASE_URL: databaseUrl, PORT: port = "8080" } = env;
  if (env.K_SERVICE && !env.NIHO_FINANCE_DOCUMENTS_BUCKET?.trim())
    throw new Error("NIHO_FINANCE_DOCUMENTS_BUCKET is not set");
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  assertNihoFinanceDatabase(databaseUrl);
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65_535) throw new Error("PORT must be 0-65535");
  return {
    databaseUrl,
    apiOrigin: env.NIHO_FINANCE_API_ORIGIN,
    appUrl: env.NIHO_FINANCE_APP_URL,
    // A development server is for this machine only.
    host: env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1",
    port: Number(port),
    onCloudRun: Boolean(env.K_SERVICE),
  };
}
