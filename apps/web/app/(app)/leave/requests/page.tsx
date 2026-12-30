import { listCompanyLeaveRequests } from "@niho-finance/db";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { Requests } from "@/app/me/leave/requests";
import { PayrollHeader } from "../../payroll/_components/payroll-header";

export const metadata = { title: "休暇申請" };
export default async function LeaveRequests() {
  await requirePageRole("accountant");
  const rows = await listCompanyLeaveRequests(await db(), await selfServiceIdentity());
  return (
    <>
      <PayrollHeader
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
