import type { AddressInfo } from "node:net";
import { createRequestHandler } from "@niho-finance/api";
import { createPrismaClient, loadRootEnv } from "@niho-finance/db";
import { readEnv } from "./env";
import { createApiServer, forwardedAddress, socketAddress } from "./server";

/** Cloud Run kills the process 10 seconds after SIGTERM. */
const STOP_WITHIN_MS = 9_000;

function log(severity: "INFO" | "ERROR", fields: Record<string, unknown>): void {
  process.stdout.write(
    `${JSON.stringify({ severity, ...fields, time: new Date().toISOString() })}\n`,
  );
}

if (process.env.NODE_ENV !== "production") loadRootEnv();
const env = readEnv(process.env);
const db = createPrismaClient({ databaseUrl: env.databaseUrl });
const server = createApiServer(
  createRequestHandler({
    db,
    apiOrigin: env.apiOrigin,
    appUrl: env.appUrl,
    access: env.access,
    onAnswer: (record) => log(record.status >= 500 ? "ERROR" : "INFO", { event: "api", ...record }),
  }),
  env.onCloudRun ? forwardedAddress : socketAddress,
);

server.listen(env.port, env.host, () => {
  log("INFO", { event: "listening", port: (server.address() as AddressInfo).port });
});

function stop(): void {
  setTimeout(() => process.exit(1), STOP_WITHIN_MS).unref();
  server.close(() => void db.$disconnect().then(() => process.exit(0)));
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
