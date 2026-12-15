import { postBookComment } from "@niho-finance/db";
import { authorizeRoute } from "@/lib/authz";
import { writeBookComment } from "@/lib/comment-api";

export async function POST(request: Request): Promise<Response> {
  const denied = await authorizeRoute("viewer", { json: true });
  if (denied) return denied;
  return writeBookComment(request, postBookComment);
}
