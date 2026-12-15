import { getPrismaClient, loadPreapprovalAttachment } from "@niho-finance/db";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";

export async function GET(
  _request: Request,
  { params }: RouteContext<"/me/preapprovals/[id]/attachment">,
) {
  const denied = await authorizeRoute("employee");
  if (denied) return denied;
  const { id } = await params;
  const file = await loadPreapprovalAttachment(getPrismaClient(), id, await selfServiceIdentity());
  if (!file) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "content-type": file.mime,
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/[!'()*]/g, (s) => `%${s.charCodeAt(0).toString(16)}`)}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
