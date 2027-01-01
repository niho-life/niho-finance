import { Prisma, type PrismaClient } from "./prisma";
import { features } from "./features";
import type { Db } from "./audit";
import {
  BACKUP_TRANSACTION,
  exportBackupSnapshot,
  type BackupTrialBalance,
  type BackupSnapshot,
} from "./backup";
export async function trialBalancesForBackup(db: Db): Promise<BackupTrialBalance[]> {
  const balances = features.find((feature) => feature.trialBalances)?.trialBalances;
  return balances ? balances(db) : [];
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
