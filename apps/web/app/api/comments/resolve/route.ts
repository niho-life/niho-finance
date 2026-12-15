import { resolveBookComment } from "@niho-finance/db";
import { authorizeRoute } from "@/lib/authz";
import { writeBookComment } from "@/lib/comment-api";

export async function POST(request: Request): Promise<Response> {
  const denied = await authorizeRoute("accountant", { json: true });
  if (denied) return denied;
  return writeBookComment(request, resolveBookComment);
}
