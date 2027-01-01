import { getDocumentSplitContext, getPrismaClient } from "@niho-finance/db";
import { authorizeRoute } from "@/lib/authz";
import { MAX_PREVIEW_PAGES } from "@/lib/documents/split";
import { createDocumentThumbnail } from "@/lib/documents/thumbnail";
import { FILE_RESPONSE_HEADERS, getDocumentStorage } from "@niho-finance/storage";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authorizeRoute("accountant", { registerFirstOwner: false });
  if (denied) return denied;
  const { id } = await params;
  const file = await getDocumentSplitContext(getPrismaClient(), id);
  if (!file?.canSplit) return new Response(null, { status: 404 });
  const page = Number(new URL(request.url).searchParams.get("page") ?? "1");
  if (!Number.isInteger(page) || page < 1 || page > MAX_PREVIEW_PAGES)
    return new Response(null, { status: 400 });
  try {
    const thumbnail = await createDocumentThumbnail(
      await getDocumentStorage().read(file.storageKey),
      file.mime,
      { page, size: file.mime === "application/pdf" ? 320 : 1200 },
    );
    if (thumbnail)
      return new Response(thumbnail, {
        headers: { ...FILE_RESPONSE_HEADERS, "Content-Type": "image/webp" },
      });
  } catch {
    return new Response(null, { status: 422, headers: FILE_RESPONSE_HEADERS });
  }
  return new Response(null, { status: 404, headers: FILE_RESPONSE_HEADERS });
}
