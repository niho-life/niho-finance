import { beforeAll } from "vitest";
import { createPrismaClient } from "../../src/client";
import { describeDatabaseUrl } from "../../src/env";
import { hasTestDatabase } from "./database";

const shared = globalThis as { __nihoFinancePrisma?: { $disconnect(): Promise<void> } };

// Each file starts from the seeded database, whatever the files before it committed.
beforeAll(async () => {
  if (!hasTestDatabase) return;
  await shared.__nihoFinancePrisma?.$disconnect();
  delete shared.__nihoFinancePrisma;
  const { database } = describeDatabaseUrl(process.env.DATABASE_URL!);
  const admin = createPrismaClient({ databaseUrl: process.env.NIHO_FINANCE_MAIN_DATABASE_URL! });
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}" TEMPLATE "${database}_seeded"`);
  } finally {
    await admin.$disconnect();
  }
});
