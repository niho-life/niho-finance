import { getPrismaClient } from "@niho-finance/db";
import { authorizeRoute } from "@/lib/authz";
import { handleApi, NO_STORE } from "@/lib/documents/api";
import { loadReadingSummaries } from "@/lib/documents/reading-summary";
import { parseIdList, type ReadingSummariesResponse } from "@/lib/documents/reading-wait";

export const dynamic = "force-dynamic";

/** `?ids=a,b` (at most 20): how far each document's reading is, asked while waiting (§10.5). */
export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeRoute("accountant", { json: true });
  if (denied) return denied;
  return handleApi(async () => {
    const ids = parseIdList(new URL(request.url).searchParams.get("ids"));
    const response: ReadingSummariesResponse = {
      documents: await loadReadingSummaries(getPrismaClient(), ids),
    };
    return Response.json(response, { headers: NO_STORE });
  });
}
