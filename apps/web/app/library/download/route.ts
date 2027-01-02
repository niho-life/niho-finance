import {
  libraryExportTree,
  libraryExportItem,
  recordLibraryExport,
  libraryExportName,
  LIBRARY_MISSING,
} from "@niho-finance/db";
import { authorizeRoute } from "@/lib/authz";
import { ApiError } from "@/lib/documents/request";
import { contentDisposition, ZIP_CONTENT_TYPE } from "@/lib/pdf/download";
import { exportLibrary } from "@/lib/library/export";
import { libraryZip, zipLimit } from "@/lib/library/zip";
import { libraryRequest } from "../files/request";

export async function GET(request: Request) {
  const denied = await authorizeRoute("library", { json: true });
  if (denied) return denied;
  return libraryRequest(request, async (db, user, storage) => {
    const ids = new URL(request.url).searchParams.getAll("id");
    if (!ids.length || ids.some((id) => !id || id.length > 64))
      throw new ApiError(400, "資料を選んでください");
    const tree = await libraryExportTree(db, user, ids);
    if (!tree) throw new ApiError(404, LIBRARY_MISSING);
    const reason = zipLimit(tree.count, tree.bytes);
    if (reason) return Response.json({ reason, folders: tree.folders }, { status: 413 });
    await recordLibraryExport(db, user, tree.ids, "zip", tree.count);
    const entries = tree.entries.map(({ path, item }) => ({
      path: item.kind === "folder" ? path + "/" : path,
      item,
    }));
    const stream = libraryZip(
      entries,
      async ({ item }) => {
        if (item.kind === "folder") return new Uint8Array();
        const current = await libraryExportItem(db, user, item.id);
        if (!current) throw new Error(LIBRARY_MISSING);
        const format =
          current.kind === "doc"
            ? "docx"
            : current.kind === "sheet"
              ? "xlsx"
              : current.kind === "link"
                ? "url"
                : "";
        const output = await exportLibrary(current, format, storage);
        if (!output) throw new Error(LIBRARY_MISSING);
        return output.bytes;
      },
      request.signal,
    );
    return new Response(stream, {
      headers: {
        "content-type": ZIP_CONTENT_TYPE,
        "content-disposition": contentDisposition(libraryExportName(tree.name + ".zip")),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  });
}
