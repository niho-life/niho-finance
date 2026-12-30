import { getPrismaClient, loadExpenseReadings } from "@niho-finance/db";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { handleApi, jsonError, NO_STORE } from "@/lib/documents/api";
import { DOCUMENT_ID_PATTERN, READING_IDS_MAX } from "@/lib/documents/reading-wait";

export async function GET(request: Request) {
  const denied = await authorizeRoute("employee", { json: true });
  if (denied) return denied;
  return handleApi(async () => {
    const user = await selfServiceIdentity();
    const ids = new URL(request.url).searchParams.get("ids")?.split(",") ?? [];
    if (ids.length > READING_IDS_MAX || ids.some((id) => !DOCUMENT_ID_PATTERN.test(id)))
      return jsonError(400, "領収書の指定を確認してください");
    const documents = await loadExpenseReadings(getPrismaClient(), [...new Set(ids)], user);
    return Response.json({ documents }, { headers: NO_STORE });
  });
}
