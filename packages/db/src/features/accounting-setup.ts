import { hasStandardData } from "../standard-data";
import { SETUP_STEPS, type SetupProgress, type SetupStep } from "../setup";
import { effectiveBooks } from "../company-features";
import type { Db } from "../audit";
export async function accountingSetup(
  db: Db,
  company: {
    booksEnabled: boolean;
    setupWalletsSkippedAt: Date | null;
    setupOpeningSkippedAt: Date | null;
  } | null,
): Promise<SetupProgress> {
  const first = company
    ? await db.fiscalYear.findFirst({ orderBy: { no: "asc" }, select: { id: true } })
    : null;
  const hasFiscalYear = first !== null;
  const hasAccounts = await hasStandardData(db);
  const walletCount = await db.wallet.count();
  const openingCount = first
    ? await db.journalEntry.count({ where: { kind: "opening", fiscalYearId: first.id } })
    : 0;

  const skipped = {
    wallets: walletCount === 0 && Boolean(company?.setupWalletsSkippedAt),
    opening: openingCount === 0 && Boolean(company?.setupOpeningSkippedAt),
  };
  const booksOff = !effectiveBooks(company);
  const done: Record<SetupStep, boolean> = {
    company: company !== null,
    fiscal_year: hasFiscalYear,
    accounts: hasAccounts,
    wallets: walletCount > 0 || skipped.wallets,
    opening: booksOff || openingCount > 0 || skipped.opening,
  };
  const current = SETUP_STEPS.find((step) => !done[step]) ?? "complete";
  return {
    ...(booksOff ? { booksOff: true } : {}),
    done,
    skipped,
    current,
    ready: done.company && done.fiscal_year && done.accounts,
  };
}
