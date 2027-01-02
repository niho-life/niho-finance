import { LIBRARY_MISSING } from "@niho-finance/db";
import { StoredFileExistsError } from "@niho-finance/storage";
import { isLocalDocumentStorage } from "@niho-finance/storage/local";
import { authorizeRoute } from "@/lib/authz";
import { ApiError, NO_STORE, readBodyBytes } from "@/lib/documents/request";
import { libraryRequest } from "../request";

export async function PUT(request: Request) {
  const denied = await authorizeRoute("library", { json: true });
  if (denied) return denied;
  return libraryRequest(request, async (db, user, storage) => {
    if (!isLocalDocumentStorage(storage)) throw new ApiError(404, LIBRARY_MISSING);
    const check = storage.verifyUpload(new URL(request.url).searchParams);
    if (!check.ok) throw new ApiError(403, "送信先を確認してもう一度アップロードしてください");
    const { key, mime, size } = check.fields;
    if (!(await db.libraryPending.findFirst({ where: { storageKey: key, uploaderId: user.id } })))
      throw new ApiError(404, LIBRARY_MISSING);
    if (request.headers.get("content-type") !== mime)
      throw new ApiError(415, "送信の形式が正しくありません");
    const bytes = await readBodyBytes(request, size);
    if (!bytes || bytes.length !== size)
      throw new ApiError(400, "送信したファイルの大きさが合いません");
    try {
      await storage.write(key, bytes, mime);
    } catch (error) {
      if (error instanceof StoredFileExistsError)
        throw new ApiError(409, "このファイルは送信済みです");
      throw error;
    }
    return new Response(null, { headers: NO_STORE });
  });
}
