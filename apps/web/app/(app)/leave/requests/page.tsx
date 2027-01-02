import { listCompanyLeaveRequests } from "@niho-finance/db";
import { redirect } from "next/navigation";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { Requests } from "@/app/me/leave/requests";
import { WorkforceHeader } from "@/components/attendance/workforce-header";

export const metadata = { title: "休暇申請" };
export default async function LeaveRequests() {
  await requirePageRole("accountant");
  if (!(await loadCompanyFeatures()).paidLeave) redirect("/");
  const rows = await listCompanyLeaveRequests(await db(), await selfServiceIdentity());
  return (
    <>
      <WorkforceHeader
        title="休暇申請"
        section="leave"
        back={{ href: "/leave", label: "有給休暇" }}
      />
      {rows.length ? (
        <Requests rows={rows} />
      ) : (
        <p className="text-sm text-muted">承認待ちの申請はありません</p>
      )}
    </>
  );
}
