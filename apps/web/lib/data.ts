import {
  countOpenFeatureWork,
  getCompanyFeatures,
  getPrismaClient,
  type PrismaClient,
} from "@niho-finance/db";
import { connection } from "next/server";
import { cache } from "react";

/**
 * Server-side reads for pages and layouts. Everything here renders per request: the book changes
 * with every write, and nothing may be read from the database at build time.
 */
export async function db(): Promise<PrismaClient> {
  await connection();
  return getPrismaClient();
}

export const loadCompanyFeatures = cache(async () => getCompanyFeatures(await db()));

export const loadNavigationFeatures = cache(async () => {
  const flags = await loadCompanyFeatures();
  if (flags.books || flags.payables || flags.expenseRequests)
    return { ...flags, openPayments: false };
  const open = await countOpenFeatureWork(await db());
  return { ...flags, openPayments: open.payables > 0 || open.expenseRequests > 0 };
});
