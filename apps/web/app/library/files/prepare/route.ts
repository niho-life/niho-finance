import { reserveLibraryUpload } from "@niho-finance/db";
import { newLibraryKey } from "@niho-finance/storage/keys";
import { authorizeRoute } from "@/lib/authz";
import { NO_STORE, readJson } from "@/lib/documents/request";
import { checkFormat, libraryRequest, prepareSchema } from "../request";

export async function POST(request: Request) {
  const denied = await authorizeRoute("library", { json: true });
  if (denied) return denied;
  return libraryRequest(request, async (db, user, storage) => {
    const body = await readJson(request, prepareSchema);
    checkFormat(body);
    const key = newLibraryKey();
    await reserveLibraryUpload(db, user, key, body);
    const target = await storage.createUploadTarget({
      key,
      byteSize: body.byteSize,
      mime: body.mime,
    });
    return Response.json({ ...target, key }, { headers: NO_STORE });
  });
}
