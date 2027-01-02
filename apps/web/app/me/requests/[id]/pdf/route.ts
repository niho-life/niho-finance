import { getPrismaClient, getCompany, getWorkflowRequest, recordExport } from "@niho-finance/db";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { workflowResponse } from "@/lib/pdf/workflow";

export async function GET(_request: Request, { params }: RouteContext<"/me/requests/[id]/pdf">) {
  const denied = await authorizeRoute("employee");
  if (denied) return denied;
  const { id } = await params;
  const db = getPrismaClient();
  const user = await selfServiceIdentity();
  const row = await getWorkflowRequest(db, id, user);
  if (!row || row.no === null || row.status === "draft" || row.status === "cancelled")
    return new Response(null, { status: 404 });
  const company = await getCompany(db);
  if (!company) return new Response(null, { status: 404 });
  const response = await workflowResponse(row, company.name);
  await recordExport(db, { kind: "workflow", format: "pdf", count: 1 }, { actor: user.email });
  return response;
}
