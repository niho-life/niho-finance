import { getPrismaClient, isDocumentDiscarded } from "@niho-finance/db";
import { authorizeRoute } from "@/lib/authz";
import { canThumbnail, createDocumentThumbnail } from "@/lib/documents/thumbnail";
import { logEvent } from "@/lib/log";
import { FILE_RESPONSE_HEADERS, getDocumentStorage } from "@niho-finance/storage";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const denied = await authorizeRoute("accountant", { registerFirstOwner: false });
  if (denied) return denied;
  const { id } = await params;
  const db = getPrismaClient();
  const file = await db.document.findUnique({
    where: { id, discardedAt: null },
    select: { mime: true, storageKey: true, thumbnail: true },
  });
  if (!file || !canThumbnail(file.mime)) return new Response(null, { status: 404 });
  let thumbnail = file.thumbnail;
  if (!thumbnail) {
    try {
      const original = await getDocumentStorage().read(file.storageKey);
      thumbnail = await createDocumentThumbnail(original, file.mime);
      if (!thumbnail) return new Response(null, { status: 404 });
      const saved = await db.document.updateMany({
        where: { id, thumbnail: null, discardedAt: null },
        data: { thumbnail },
      });
      // Cancelled while the thumbnail was made (13 §4.2): it is neither stored nor shown.
      if (saved.count === 0 && (await isDocumentDiscarded(db, id)))
        return new Response(null, { status: 404 });
    } catch {
      logEvent("WARNING", "document.thumbnail_failed", { mime: file.mime });
      return new Response(null, { status: 422, headers: FILE_RESPONSE_HEADERS });
    }
  }
  return new Response(thumbnail, {
    headers: { ...FILE_RESPONSE_HEADERS, "content-type": "image/webp" },
  });
}
