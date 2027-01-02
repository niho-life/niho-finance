import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPrismaClient } from "../../src/client";
import { describeDatabaseUrl } from "../../src/env";
import { seedDatabase } from "../../src/seed";
import { resolveTestDatabase } from "./database";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function databaseName(url: string): string {
  const { database } = describeDatabaseUrl(url);
  if (!/^[a-z0-9_]+$/.test(database))
    throw new Error(`Unexpected test database name "${database}"`);
  return database;
}

/**
 * Drops and recreates the test database, applies the migrations with `prisma migrate deploy`,
 * copies it (migrated, still empty) to the empty and the restore test databases, then seeds the
 * test database and copies it as the template from which every file starts (fresh-database.ts).
 * The teardown drops all of them but the test database.
 */
export default async function setup(): Promise<(() => Promise<void>) | undefined> {
  const database = resolveTestDatabase();
  if (!database) {
    console.warn("[test:db] DATABASE_URL is not set: database tests are skipped.");
    return undefined;
  }
  const name = databaseName(database.testUrl);
  const emptyName = databaseName(database.emptyUrl);
  const restoreName = databaseName(database.restoreUrl);
  const journalTemplate = name + "_journal_template";
  const seeded = name + "_seeded";
  const { host, port } = describeDatabaseUrl(database.testUrl);

  const admin = createPrismaClient({ databaseUrl: database.mainUrl });
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${emptyName}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${restoreName}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);

    execFileSync("npx", ["--no-install", "prisma", "migrate", "deploy"], {
      cwd: packageDir,
      env: { ...process.env, DATABASE_URL: database.testUrl },
      stdio: "pipe",
    });
    // Nothing is connected to the migrated test database yet, so it can serve as a template.
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${journalTemplate}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${journalTemplate}" TEMPLATE "${name}"`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${emptyName}" TEMPLATE "${name}"`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${restoreName}" TEMPLATE "${name}"`);
  } finally {
    await admin.$disconnect();
  }

  const prisma = createPrismaClient({ databaseUrl: database.testUrl });
  try {
    await seedDatabase(prisma);
    await prisma.payrollSettings.create({
      data: { id: 1, kenpoPrefecture: "14", employmentInsuranceBusiness: "general" },
    });
  } finally {
    await prisma.$disconnect();
  }
  const copy = createPrismaClient({ databaseUrl: database.mainUrl });
  try {
    await copy.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${seeded}" WITH (FORCE)`);
    await copy.$executeRawUnsafe(`CREATE DATABASE "${seeded}" TEMPLATE "${name}"`);
  } finally {
    await copy.$disconnect();
  }
  console.log(
    `[test:db] ${name} at ${host}:${port}: recreated, migrated and seeded; ${emptyName}, ${restoreName}: migrated only.`,
  );

  return async () => {
    const teardown = createPrismaClient({ databaseUrl: database.mainUrl });
    try {
      await teardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${seeded}" WITH (FORCE)`);
      await teardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${journalTemplate}" WITH (FORCE)`);
      await teardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${emptyName}" WITH (FORCE)`);
      await teardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${restoreName}" WITH (FORCE)`);
    } finally {
      await teardown.$disconnect();
    }
  };
}
