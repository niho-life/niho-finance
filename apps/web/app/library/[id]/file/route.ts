import {
  recordLibraryExport,
  libraryExportName,
  libraryFile,
  LIBRARY_MISSING,
} from "@niho-finance/db";
import { decodeCsvBytes } from "@niho-finance/ledger";
import { StoredFileNotFoundError } from "@niho-finance/storage";
import { fileBytesResponse } from "@niho-finance/storage/response";
import { authorizeRoute } from "@/lib/authz";
import { ApiError } from "@/lib/documents/request";
import { libraryRequest } from "../../files/request";

export async function GET(request: Request, { params }: RouteContext<"/library/[id]/file">) {
  const denied = await authorizeRoute("library", { json: true });
  if (denied) return denied;
  return libraryRequest(request, async (db, user, storage) => {
    const { id } = await params;
    const query = new URL(request.url).searchParams;
    const file = await libraryFile(db, user, id, query.get("version") ?? undefined);
    if (!file) throw new ApiError(404, LIBRARY_MISSING);
    const inline = file.inline && query.get("download") !== "1";
    const { mime, storageKey } = file;
    const filename = inline ? file.name : libraryExportName(file.name);
    try {
      // Shift_JIS reads as UTF-8 on the screen; a download keeps the bytes.
      if (inline && mime.startsWith("text/")) {
        const { text } = decodeCsvBytes(await storage.read(storageKey));
        return fileBytesResponse(new TextEncoder().encode(text), {
          mime: "text/plain; charset=utf-8",
          filename,
          inline,
        });
      }
      const response = await storage.fileResponse(storageKey, { mime, filename, inline });
      if (query.get("download") === "1") await recordLibraryExport(db, user, [id], "file", 1);
      return response;
    } catch (error) {
      if (error instanceof StoredFileNotFoundError) throw new ApiError(404, LIBRARY_MISSING);
      throw error;
    }
  });
}
