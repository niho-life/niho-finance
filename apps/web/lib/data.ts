import {
  getCompany,
  getPrismaClient,
  getSetupProgress,
  countInboxDocuments,
  countPendingWalletTransactions,
  loadHomeTodos,
  loadCurrentFiscalYear,
  todayInJapan,
  type PrismaClient,
} from "@niho-finance/db";
import { redirect } from "next/navigation";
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

export const loadSetupProgress = cache(async () => getSetupProgress(await db()));

/** Shared for the app shell's badge and the home summary during one request. */
export const loadHomeActionItems = cache(async (today: ReturnType<typeof todayInJapan>) =>
  loadHomeTodos(await db(), today),
);

/** Count the two action lists currently bundled under 要対応 (statements and unlinked evidence). */
export const loadActionBadgeCount = cache(async () => {
  const prisma = await db();
  const [statements, evidence] = await Promise.all([
    countPendingWalletTransactions(prisma),
    countInboxDocuments(prisma),
  ]);
  return statements + evidence;
});

/** The app needs the setup's steps 1–3 (事業所・会計期間・勘定科目); otherwise the wizard opens. */
export async function requireSetupReady(): Promise<void> {
  const progress = await loadSetupProgress();
  if (!progress.ready) redirect("/setup");
}

export interface ShellContext {
  today: ReturnType<typeof todayInJapan>;
  companyName: string | null;
  /** 第 n 期 of today. */
  fiscalYearNo: number | null;
}

export const loadShell = cache(async (): Promise<ShellContext> => {
  const prisma = await db();
  const today = todayInJapan();
  const company = await getCompany(prisma);
  const fiscalYear = await loadCurrentFiscalYear(prisma, today);
  return { today, companyName: company?.name ?? null, fiscalYearNo: fiscalYear?.no ?? null };
});
