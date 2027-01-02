import {
  appendAuditLog,
  getPrismaClient,
  documentSearchSchema,
  loadDocumentIdsForArchive,
  loadSelectedDocumentsForArchive,
} from "@niho-finance/db";
import { buildDocumentsArchive } from "@niho-finance/reports";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { assertSameOrigin, handleApi, jsonError, readBodyBytes } from "@/lib/documents/api";
import { zipResponse } from "@/lib/pdf/download";
import { getDocumentStorage, StoredFileNotFoundError } from "@niho-finance/storage";

const MAX_BYTES = 25 * 1024 * 1024;

export async function POST(request: Request): Promise<Response> {
  const denied = await authorizeRoute("accountant", { json: true });
  if (denied) return denied;
  return handleApi(async () => {
    assertSameOrigin(request);
    const body = await readBodyBytes(request, 8_192);
    if (!body) return jsonError(413, "ダウンロードの対象が多すぎます");
    const form = new URLSearchParams(new TextDecoder().decode(body));
    const all = form.get("all") === "1";
    const selected = [...new Set(form.getAll("documentId"))];
    if (
      !all &&
      (!selected.length ||
        selected.length > 50 ||
        !selected.every((id) => /^[A-Za-z0-9_-]{1,80}$/.test(id)))
    ) {
      return jsonError(400, "ダウンロードする証憑を選び直してください");
    }
    const db = getPrismaClient();
    const filter = all
      ? documentSearchSchema.parse({
          ...Object.fromEntries(new URLSearchParams(form.get("filters") ?? "")),
          page: "1",
        })
      : null;
    const ids = filter ? await loadDocumentIdsForArchive(db, filter) : selected;
    if (!ids.length) return jsonError(404, "ダウンロードする証憑がありません");
    const documents = await loadSelectedDocumentsForArchive(db, ids);
    if (documents.length !== ids.length) {
      return jsonError(404, "見つからない証憑があります。画面を読み込み直してください");
    }
    if (documents.reduce((sum, document) => sum + document.byteSize, 0) > MAX_BYTES) {
      return jsonError(413, "合計 25 MB 以内になるよう証憑を選び直してください");
    }
    const storage = getDocumentStorage();
    const archive = await buildDocumentsArchive(documents, {
      fetchFile: async (document) => {
        try {
          return await storage.read(document.storageKey);
        } catch (error) {
          if (error instanceof StoredFileNotFoundError) return null;
          throw error;
        }
      },
    });
    if (archive.missing.length) {
      return jsonError(404, "保存先に見つからない原本があります");
    }
    await appendAuditLog(db, {
      actor: await actor(),
      action: "document.archive.download",
      entity: "document",
      after: { documentIds: ids, count: archive.fileCount },
    });
    return zipResponse(archive.zip, "documents.zip");
  });
}
