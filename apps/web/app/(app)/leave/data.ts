import { loadPaidLeave } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";

export async function leaveData(employeeId?: string) {
  await requirePageRole("accountant");
  if (!(await loadCompanyFeatures()).paidLeave) redirect("/");
  return loadPaidLeave(await db(), await selfServiceIdentity(), employeeId);
}
export type LeaveData = Awaited<ReturnType<typeof leaveData>>;
export type Person = LeaveData["rows"][number];
