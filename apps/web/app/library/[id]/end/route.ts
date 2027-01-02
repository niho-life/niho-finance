import { endLibraryEdit, LIBRARY_MISSING, SettingsError } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { ApiError, handleApi, NO_STORE, readBodyBytes } from "@/lib/documents/request";

const schema = z.object({ key: z.string().min(1).max(256) }).strict();

export async function POST(request: Request, { params }: RouteContext<"/library/[id]/end">) {
  const denied = await authorizeRoute("library", { json: true });
  if (denied) return denied;
  return handleApi(async () => {
    // `request.url` names the host inside Cloud Run, so the origin is not compared with it. The key is
    // a random value only the page that writes knows.
    const site = request.headers.get("sec-fetch-site");
    if (site && site !== "same-origin") throw new ApiError(403, "アプリの画面から操作してください");
    const bytes = await readBodyBytes(request, 4096);
    let value: unknown;
    try {
      if (bytes) value = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new ApiError(400, "送信の形式が正しくありません");
    }
    const input = schema.parse(value);
    const { id } = await params;
    try {
      await endLibraryEdit(await db(), await selfServiceIdentity("library"), id, input);
    } catch (error) {
      if (error instanceof SettingsError && error.message === LIBRARY_MISSING)
        throw new ApiError(404, LIBRARY_MISSING);
      throw error;
    }
    revalidatePath("/library", "layout");
    return new Response(null, { status: 204, headers: NO_STORE });
  });
}
