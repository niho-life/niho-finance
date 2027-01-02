import { getPrismaClient, loadContractDocument } from "@niho-finance/db";
import { handleApi, jsonError } from "@/lib/documents/api";
import { getDocumentStorage, StoredFileNotFoundError } from "@niho-finance/storage";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; documentId: string }> },
): Promise<Response> {
  const denied = await authorizeRoute("employee", { registerFirstOwner: false });
  if (denied) return denied;
  return handleApi(async () => {
    const { id, documentId } = await context.params;
    const file = await loadContractDocument(
      getPrismaClient(),
      id,
      documentId,
      await selfServiceIdentity(),
    );
    if (!file) return jsonError(404, "証憑が見つかりません。画面を読み込み直してください");
    try {
      return await getDocumentStorage().fileResponse(file.storageKey, {
        mime: file.mime,
        filename: file.name,
      });
    } catch (error) {
      if (error instanceof StoredFileNotFoundError)
        return jsonError(404, "ファイルが見つかりません。保存先を確かめてください");
      throw error;
    }
  });
}
