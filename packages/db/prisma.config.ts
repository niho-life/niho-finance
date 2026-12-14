import path from "node:path";
import { parseArgs } from "node:util";
import { defineConfig } from "prisma/config";
import { assertNihoFinanceDatabase, loadRootEnv } from "./src/env";

// With a config file Prisma does not read `.env` itself: apply the repository root `.env`.
loadRootEnv();

// Commands that connect to the database must never run against another project's database.
const DATABASE_COMMANDS = new Set(["migrate", "db", "studio"]);
const databaseUrl = process.env.DATABASE_URL || undefined;
const {
  positionals: [command],
  values: { url: overrideUrls },
} = parseArgs({
  options: { url: { type: "string", multiple: true } },
  allowPositionals: true,
  strict: false,
});
if (command && DATABASE_COMMANDS.has(command)) {
  if (databaseUrl) assertNihoFinanceDatabase(databaseUrl);
  for (const url of overrideUrls ?? []) {
    if (typeof url === "string") assertNihoFinanceDatabase(url);
  }
}

export default defineConfig({
  schema: path.join("prisma", "schema.prisma"),
  ...(databaseUrl && { datasource: { url: databaseUrl } }),
  migrations: {
    path: path.join("prisma", "migrations"),
    seed: "tsx prisma/seed.ts",
  },
});
