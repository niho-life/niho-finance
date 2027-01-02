export { ApiError, assertSameOrigin } from "./origin";
import {
  documentFileSchema,
  enumField,
  idField,
  optionalEnumField,
  optionalIdField,
  optionalText,
  requiredText,
} from "@niho-finance/db";
import { DOCUMENT_KINDS, DOCUMENT_LINK_KINDS, normalizeDocumentMime } from "@niho-finance/ledger";
import { z } from "zod";
import { isSafeDocumentKey } from "@niho-finance/storage/keys";

export { NO_STORE, jsonError, readJson, readBodyBytes, handleApi } from "./request";

/** The browser's `File.type` and name → an accepted MIME type (kept as sent when there is none). */
function withNormalizedMime(body: unknown): unknown {
  if (typeof body !== "object" || body === null) return body;
  const { mime, originalName } = body as { mime?: unknown; originalName?: unknown };
  const normalized = normalizeDocumentMime(
    typeof mime === "string" ? mime : "",
    typeof originalName === "string" ? originalName : "",
  );
  return { ...body, mime: normalized ?? mime };
}

/** `POST /api/documents/prepare` (`PrepareRequest` in `api-types.ts`). */
export const prepareRequestSchema = z.preprocess(
  withNormalizedMime,
  documentFileSchema
    .extend({ mailAttachmentOnly: z.boolean().default(false) })
    .refine(({ mime }) => mime !== "message/rfc822", "メール原本は転送で取り込んでください"),
);

/**
 * `POST /api/documents/complete` (`CompleteRequest` in `api-types.ts`): the prepared upload, plus a
 * replacement (`supersedesId` and `reason`) or a link to create in the same transaction.
 */
export const completeRequestSchema = z.preprocess(
  withNormalizedMime,
  documentFileSchema
    .extend({
      mailAttachmentOnly: z.boolean().default(false),
      key: requiredText("送信先", 300).refine(isSafeDocumentKey, {
        error: "送信先が正しくありません。もう一度アップロードしてください",
      }),
      /** Defaults to 明細書 for CSV, 領収書 otherwise. Ignored for a replacement (inherited). */
      kind: optionalEnumField("種別", DOCUMENT_KINDS),
      supersedesId: optionalIdField("差し替える証憑"),
      emailOriginalId: optionalIdField("受信メール"),
      reason: optionalText("理由", 200),
      link: z
        .object({ kind: enumField("紐づける先", DOCUMENT_LINK_KINDS), id: idField("紐づける先") })
        .nullish(),
    })
    .refine(({ mime }) => mime !== "message/rfc822", "メール原本は転送で取り込んでください")
    .refine(
      ({ mailAttachmentOnly, link, supersedesId, emailOriginalId }) =>
        !mailAttachmentOnly || (!link && !supersedesId && !emailOriginalId),
      "送付用のファイルは証憑に紐づけられません",
    ),
);
