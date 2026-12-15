import { loadLaborNotice } from "@niho-finance/db";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { laborNoticeResponse } from "@/lib/pdf/labor-notice";

export async function GET(_request: Request, { params }: RouteContext<"/me/payslips/terms/[id]">) {
  const denied = await authorizeRoute("employee", { allowPayrollOnly: true });
  if (denied) return denied;
  const { id } = await params;
  const user = await selfServiceIdentity("payroll");
  const notice = user.employeeId
    ? await loadLaborNotice(await db(), user.employeeId, id, user.email, "export", true)
    : null;
  return notice
    ? laborNoticeResponse(notice)
    : new Response("通知書が見つかりません", { status: 404 });
}
