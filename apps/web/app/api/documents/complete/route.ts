import {
  attachEmailDocument,
  getPrismaClient,
  isStagedUpload,
  linkDocument,
  lockStorageKey,
  registerDocument,
  replaceDocument,
  runInTransaction,
  SettingsError,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import {
  assertSameOrigin,
  completeRequestSchema,
  handleApi,
  NO_STORE,
  readJson,
} from "@/lib/documents/api";
import type { CompleteResponse } from "@/lib/documents/api-types";
import { actor } from "@/lib/actor";
import { removeUnusedPhoto } from "@/lib/documents/staging";
import { getEvidenceStorages } from "@niho-finance/storage";
import { verifyUploadedFile } from "@niho-finance/storage/save";
import { authorizeRoute } from "@/lib/authz";
import { scheduleAutomaticReading } from "@/lib/reader/automatic";

export const dynamic = "force-dynamic";

/**
 * After the browser uploaded the file (13-documents §7): the stored object is checked (size,
 * SHA-256, first bytes), then registered — or registered as the replacement of `supersedesId` —
 * and linked to `link` in the same transaction. A photo in the staging storage (§4.2) that no
 * document took is deleted again.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = await authorizeRoute("accountant", { json: true });
  if (denied) return denied;
  return handleApi(async () => {
    assertSameOrigin(request);
    const body = await readJson(request, completeRequestSchema);
    const { documents: storage, kept, staging } = getEvidenceStorages();
    const by = { actor: await actor() };
    const file = {
      storageKey: body.key,
      sha256: body.sha256,
      mime: body.mime,
      byteSize: body.byteSize,
      originalName: body.originalName,
      source: body.source,
    };
    const register = async (tx: Parameters<Parameters<typeof runInTransaction>[1]>[0]) => {
      // From here the photo cannot be deleted as unused; before, another request may have done it.
      await lockStorageKey(tx, body.key);
      const inKept = (await kept.stat(body.key)) !== null;
      const inStaging = !inKept && staging !== null && (await staging.stat(body.key)) !== null;
      if (!inKept && !inStaging) {
        throw new SettingsError(
          "送信したファイルが見つかりません。もう一度アップロードしてください",
        );
      }
      const stagedUpload = isStagedUpload({
        ...body,
        replacesEvidence: Boolean(body.supersedesId ?? body.emailOriginalId),
      });
      const result = body.supersedesId
        ? await replaceDocument(
            tx,
            { id: body.supersedesId, reason: body.reason, replacement: file },
            { ...by, inStaging },
          )
        : await registerDocument(
            tx,
            {
              ...file,
              mailAttachmentOnly: body.mailAttachmentOnly,
              kind: body.kind ?? (body.mime === "text/csv" ? "statement" : "receipt"),
            },
            { ...by, ...(inStaging ? { staging: stagedUpload ? "staged" : "keeping" } : {}) },
          );
      if (body.link) {
        await linkDocument(tx, { ...body.link, documentId: result.document.id }, by);
      }
      if (body.emailOriginalId)
        await attachEmailDocument(tx, body.emailOriginalId, result.document.id, by.actor);
      return result;
    };
    let saved: Awaited<ReturnType<typeof register>>;
    try {
      await verifyUploadedFile(storage, {
        key: body.key,
        sha256: body.sha256,
        mime: body.mime,
        byteSize: body.byteSize,
      });
      saved = await runInTransaction(getPrismaClient(), register);
    } catch (error) {
      await removeUnusedPhoto(body.key);
      throw error;
    }
    if (saved.duplicate) await removeUnusedPhoto(body.key);
    const reading =
      !saved.duplicate &&
      !body.mailAttachmentOnly &&
      (await scheduleAutomaticReading(saved.document.id, body.mime));
    revalidatePath("/", "layout");
    const response: CompleteResponse = {
      documentId: saved.document.id,
      duplicate: saved.duplicate,
      items: {
        date: saved.document.txnDate,
        amount: saved.document.amount?.toString() ?? null,
        reading,
      },
    };
    return Response.json(response, { headers: NO_STORE });
  });
}
