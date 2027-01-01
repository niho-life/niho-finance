import { Prisma, type PrismaClient } from "./prisma";
import { loadTrialBalance } from "./queries";
import { fromDbDate } from "./dates";
import type { Db } from "./audit";
import {
  BACKUP_TRANSACTION,
  exportBackupSnapshot,
  toBackupJson,
  type BackupTrialBalance,
  type BackupSnapshot,
} from "./backup";
/** The trial balance of every fiscal year (by 第 n 期), JSON-safe: what a restore must reproduce. */
export async function trialBalancesForBackup(db: Db): Promise<BackupTrialBalance[]> {
  const fiscalYears = await db.fiscalYear.findMany({ orderBy: { no: "asc" } });
  const result: BackupTrialBalance[] = [];
  for (const fiscalYear of fiscalYears) {
    result.push({
      fiscalYearNo: fiscalYear.no,
      startDate: fromDbDate(fiscalYear.startDate),
      endDate: fromDbDate(fiscalYear.endDate),
      trialBalance: toBackupJson(await loadTrialBalance(db, fiscalYear.id)),
    });
  }
  return result;
}

export interface BackupExport<Extra = undefined> {
  snapshot: BackupSnapshot;
  trialBalances: BackupTrialBalance[];
  /** What `options.extra` read in the same view of the database. */
  extra: Extra | undefined;
}

/**
 * The snapshot and the trial balances from one view of the database (REPEATABLE READ), so the
 * trial balances are exactly those of the snapshot even when something is posted meanwhile.
 * `extra` reads more in the same view (the job adds the reports' CSV / beancount source, S7).
 */
export async function exportBackup<Extra = undefined>(
  prisma: PrismaClient,
  options: { now?: Date; extra?: (tx: Db) => Promise<Extra> } = {},
): Promise<BackupExport<Extra>> {
  return prisma.$transaction(
    async (tx) => ({
      snapshot: await exportBackupSnapshot(tx, options),
      trialBalances: await trialBalancesForBackup(tx),
      extra: options.extra ? await options.extra(tx) : undefined,
    }),
    { ...BACKUP_TRANSACTION, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}
