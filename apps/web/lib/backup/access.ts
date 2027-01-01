import { canHandlePayroll, featureBackupDenial } from "@niho-finance/db";
import { currentUser } from "../authz";
import { db } from "../data";

/** Why the signed-in user may not download the full backup (23 §1, 30 §3); null when they may. */
export async function backupDenial() {
  const user = await currentUser();
  if (user.state === "unregistered" || !canHandlePayroll(user))
    return "全データの控えには給与を扱う権限が必要です";
  return featureBackupDenial(await db(), user);
}
