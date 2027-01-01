import { getDocumentTimestamp, getPrismaClient } from "@niho-finance/db";
import { authorizeRoute } from "@/lib/authz";
import { handleApi, jsonError } from "@/lib/documents/api";
import { getDocumentStorage, StoredFileNotFoundError } from "@niho-finance/storage";

export const dynamic = "force-dynamic";

/** The timestamp certificate of a document (13-documents §4.3), as `GET …/file` serves files. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const denied = await authorizeRoute("accountant", { registerFirstOwner: false });
  if (denied) return denied;
  return handleApi(async () => {
    const { id } = await context.params;
    const view = await getDocumentTimestamp(getPrismaClient(), id, null);
    if (!view?.certificate) return jsonError(404, "タイムスタンプの証明書がありません");
    try {
      return await getDocumentStorage().fileResponse(view.certificate.key, {
        mime: "application/pdf",
        filename: "タイムスタンプ証明書.pdf",
      });
    } catch (error) {
      if (error instanceof StoredFileNotFoundError) {
        return jsonError(404, "ファイルが見つかりません。保存先を確かめてください");
      }
      throw error;
    }
  });
}
