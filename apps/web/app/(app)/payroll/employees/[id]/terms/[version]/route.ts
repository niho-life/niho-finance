import { loadLaborNotice } from "@niho-finance/db";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { db } from "@/lib/data";
import { laborNoticeResponse } from "@/lib/pdf/labor-notice";

export async function GET(
  _request: Request,
  { params }: RouteContext<"/payroll/employees/[id]/terms/[version]">,
) {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { id, version } = await params;
  const notice = await loadLaborNotice(await db(), id, version, await actor(), "export");
  return notice
    ? laborNoticeResponse(notice)
    : new Response("通知書が見つかりません", { status: 404 });
}
