import { getCompany, loadBackupSource, type Db } from "@niho-finance/db";
import { buildBackupFiles } from "@niho-finance/reports";

/** `book/` of the daily backup; nothing before the company exists. */
export async function backupBook(db: Db, now: Date) {
  return (await getCompany(db)) ? buildBackupFiles(await loadBackupSource(db), { now }) : [];
}
