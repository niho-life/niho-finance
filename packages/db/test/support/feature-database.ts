import { expect, vi } from "vitest";
import {
  bootstrapStandardData,
  createCompany,
  createFirstFiscalYear,
  createWallet,
  getCompanyFeatures,
  getSetupProgress,
  registerFirstOwner,
  type PrismaClient,
} from "../../src";
import { createPrismaClient } from "../../src/client";
import { describeDatabaseUrl } from "../../src/env";
import { testPrisma } from "./prisma";

export const owner = {
  actor: "owner@example.invalid",
  role: "owner",
  payrollDetail: true,
} as const;
export const email = "worker@example.invalid";
export const day = "2026-12-25";

export async function withFeatureDatabase(name: string, run: (db: PrismaClient) => Promise<void>) {
  const admin = testPrisma();
  const url = new URL(process.env.DATABASE_URL!);
  const base = describeDatabaseUrl(url.toString()).database;
  const database = base + "_" + name;
  if (!/^[a-z0-9_]+$/u.test(database)) throw new Error("invalid test database");
  const drop = () => admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  await drop();
  await admin.$executeRawUnsafe(
    `CREATE DATABASE "${database}" TEMPLATE "${base}_journal_template"`,
  );
  url.pathname = "/" + database;
  const db = createPrismaClient({ databaseUrl: url.toString() });
  vi.stubEnv(
    "NIHO_FINANCE_PERSONAL_DATA_KEYS",
    JSON.stringify({
      active: "fixture",
      keys: { fixture: Buffer.alloc(32, 17).toString("base64url") },
    }),
  );
  try {
    await run(db);
  } finally {
    vi.unstubAllEnvs();
    await db.$disconnect();
    await drop();
  }
}

export async function registerCompany(db: PrismaClient, registration?: string) {
  await registerFirstOwner(db, owner.actor, owner);
  await createCompany(
    db,
    {
      name: "架空株式会社",
      foundedOn: "2026-01-01",
      fiscalYearEndMonth: 12,
      ...(registration
        ? { invoiceRegistrationNumber: registration, invoiceRegisteredOn: "2026-01-01" }
        : {}),
    },
    owner,
  );
}

export async function setupAccounting(db: PrismaClient) {
  await createFirstFiscalYear(
    db,
    {
      endDate: "2026-12-31",
      consumptionTax: "general",
      accountingMethod: "tax_inclusive",
    },
    owner,
  );
  await bootstrapStandardData(db, owner);
  const wallet = await createWallet(db, { name: "架空銀行", kind: "bank" }, owner);
  expect(await getSetupProgress(db)).toMatchObject({
    current: "complete",
    ready: true,
    booksOff: true,
  });
  expect(await getCompanyFeatures(db)).toMatchObject({
    books: false,
    planning: false,
    monthlyAdjustments: false,
  });
  return wallet;
}
