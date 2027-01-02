import {
  addLibraryFile,
  addLibraryImage,
  replaceLibraryFile,
  LIBRARY_MISSING,
  runInTransaction,
  lockSettings,
} from "@niho-finance/db";
import { verifyLibraryFile } from "@niho-finance/storage";
import { authorizeRoute } from "@/lib/authz";
import { ApiError, NO_STORE, readJson } from "@/lib/documents/request";
import { checkFormat, libraryRequest, completeSchema } from "../request";

export async function POST(request: Request) {
  const denied = await authorizeRoute("library", { json: true });
  if (denied) return denied;
  return libraryRequest(request, async (db, user, storage) => {
    const body = await readJson(request, completeSchema);
    const originalName = checkFormat(body);
    const where = { storageKey: body.key, uploaderId: user.id };
    if (!(await db.libraryPending.findFirst({ where }))) throw new ApiError(404, LIBRARY_MISSING);
    const file = await verifyLibraryFile(storage, { ...body, originalName });
    const result = await runInTransaction(db, async (tx) => {
      await lockSettings(tx, "library");
      if (!(await tx.libraryPending.findFirst({ where }))) throw new ApiError(404, LIBRARY_MISSING);
      if ("imageFor" in body) return addLibraryImage(tx, user, { imageFor: body.imageFor, file });
      return "itemId" in body
        ? replaceLibraryFile(tx, user, body.itemId, file, body.revision)
        : addLibraryFile(tx, user, { parentId: body.parentId, file });
    });
    return Response.json(result, { headers: NO_STORE });
  });
}
