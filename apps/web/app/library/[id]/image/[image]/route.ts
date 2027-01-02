import { libraryImage, LIBRARY_MISSING } from "@niho-finance/db";
import { StoredFileNotFoundError } from "@niho-finance/storage";
import { authorizeRoute } from "@/lib/authz";
import { ApiError } from "@/lib/documents/request";
import { libraryRequest } from "../../../files/request";

export async function GET(
  request: Request,
  { params }: RouteContext<"/library/[id]/image/[image]">,
) {
  const denied = await authorizeRoute("library", { json: true });
  if (denied) return denied;
  return libraryRequest(request, async (db, user, storage) => {
    const { id, image } = await params;
    const file = await libraryImage(db, user, id, image);
    if (!file) throw new ApiError(404, LIBRARY_MISSING);
    try {
      return await storage.fileResponse(file.storageKey, {
        mime: file.mime,
        filename: "image",
        inline: true,
      });
    } catch (error) {
      if (error instanceof StoredFileNotFoundError) throw new ApiError(404, LIBRARY_MISSING);
      throw error;
    }
  });
}
