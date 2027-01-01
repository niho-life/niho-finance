import { getPaymentRequest, getPrismaClient } from "@niho-finance/db";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { getDocumentStorage } from "@niho-finance/storage";

export async function GET(
  _request: Request,
  context: RouteContext<"/me/payment-requests/[id]/evidence">,
) {
  const denied = await authorizeRoute("employee");
  if (denied) return denied;
  const { id } = await context.params;
  const db = getPrismaClient();
  const request = await getPaymentRequest(db, id, await selfServiceIdentity());
  if (!request) return new Response(null, { status: 404 });
  const document = await db.document.findFirst({
    where: { id: request.documentId, status: { not: "voided" } },
    select: { storageKey: true, mime: true },
  });
  if (!document) return new Response(null, { status: 404 });
  const bytes = await getDocumentStorage().read(document.storageKey);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": document.mime,
      "content-disposition": "inline",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
