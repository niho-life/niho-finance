import { loadTrialBalance } from "./queries";
import { fromDbDate } from "./dates";
import type { Db } from "./audit";
import { toBackupJson, type BackupTrialBalance } from "./backup";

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
