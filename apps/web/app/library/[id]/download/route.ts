import { libraryExportItem, recordLibraryExport, LIBRARY_MISSING } from "@niho-finance/db";
import { StoredFileNotFoundError } from "@niho-finance/storage";
import { authorizeRoute } from "@/lib/authz";
import { ApiError } from "@/lib/documents/request";
import { downloadResponse } from "@/lib/pdf/download";
import { exportLibrary } from "@/lib/library/export";
import { libraryRequest } from "../../files/request";

export async function GET(request: Request, { params }: RouteContext<"/library/[id]/download">) {
  const denied = await authorizeRoute("library", { json: true });
  if (denied) return denied;
  return libraryRequest(request, async (db, user, storage) => {
    const { id } = await params;
    const query = new URL(request.url).searchParams;
    const format = query.get("format") ?? "";
    const item = await libraryExportItem(db, user, id, query.get("version") ?? undefined);
    if (!item) throw new ApiError(404, LIBRARY_MISSING);
    if (!["doc", "sheet"].includes(item.kind)) throw new ApiError(400, "文書か表を選んでください");
    try {
      const output = await exportLibrary(item, format, storage);
      if (!output) throw new ApiError(400, "書き出しの形式を確認してください");
      await recordLibraryExport(db, user, [id], format, 1);
      return downloadResponse(output.bytes, { fileName: output.name, contentType: output.mime });
    } catch (error) {
      if (error instanceof StoredFileNotFoundError) throw new ApiError(404, LIBRARY_MISSING);
      throw error;
    }
  });
}
