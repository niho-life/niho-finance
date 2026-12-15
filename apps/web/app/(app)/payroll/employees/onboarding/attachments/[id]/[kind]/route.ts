import { getPrismaClient, loadOnboardingAttachment } from "@niho-finance/db";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { downloadResponse } from "@/lib/pdf/download";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  {
    params,
  }: {
    params: Promise<{ id: string; kind: string }>;
  },
): Promise<Response> {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { id, kind } = await params;
  if (kind !== "tax" && kind !== "previous")
    return new Response("添付が見つかりません", { status: 404 });
  const file = await loadOnboardingAttachment(getPrismaClient(), id, kind, {
    actor: await actor(),
  });
  if (!file) return new Response("添付が見つかりません", { status: 404 });
  const extension =
    file.mediaType === "application/pdf" ? "pdf" : file.mediaType === "image/png" ? "png" : "jpg";
  return downloadResponse(file.bytes, {
    fileName: `${kind}.${extension}`,
    utf8FileName: `${kind === "tax" ? "扶養控除等申告書" : "前職の源泉徴収票"}.${extension}`,
    contentType: file.mediaType,
  });
}
