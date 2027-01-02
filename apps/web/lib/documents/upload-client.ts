import {
  DOCUMENT_MAX_BYTES,
  normalizeDocumentMime,
  type DocumentKind,
  type DocumentLinkKind,
  type DocumentSource,
} from "@niho-finance/ledger";
import {
  errorOf,
  postJson,
  PUT_ERROR,
  send,
  sha256Hex,
  UploadFailure,
  type UploadState,
  SERVER_ERROR,
} from "./upload-transport";
import type {
  CompleteRequest,
  CompleteResponse,
  PrepareRequest,
  PrepareResponse,
} from "./api-types";

/*
 * The browser side of an upload (13-documents §3.1): check the file → SHA-256 → prepare (a file
 * that is already stored is not sent again) → PUT to the upload target → complete. No React: the
 * screens call it and show the states. Messages are owner-facing; the server's own `{ error }` is
 * shown as it is.
 */

/** Where one file is: 計算中 / 送信中 / 登録中. */
export type { UploadState } from "./upload-transport";

export type UploadResult =
  /** `saved`: stored now. `duplicate`: a document that is not voided already has the file. */
  | { outcome: "saved" | "duplicate"; documentId: string; items?: CompleteResponse["items"] }
  | { outcome: "error"; message: string };

export interface UploadOptions {
  source: DocumentSource;
  mailAttachmentOnly?: boolean;
  /** Defaults on the server: 明細書 for CSV, 領収書 otherwise. */
  kind?: DocumentKind | null;
  /** Replace this document (its items and links move to the new one; it is voided). */
  supersedesId?: string | null;
  emailOriginalId?: string | null;
  /** Required with `supersedesId`. */
  reason?: string | null;
  /** Link the new document in the same transaction. */
  link?: { kind: DocumentLinkKind; id: string } | null;
  onState?: (state: UploadState) => void;
}

// The same wording as the server's checks (packages/db `documentFileSchema`).
const FORMAT_ERROR =
  "この形式のファイルは保存できません。画像（JPEG・PNG・WebP・HEIC）・PDF・CSV を選んでください";
const TOO_LARGE_ERROR = "ファイルは 20 MB までです。小さくしてから選び直してください";
const EMPTY_ERROR = "空のファイルは保存できません。中身のあるファイルを選んでください";
export { errorOf, postJson, PUT_ERROR, send, sha256Hex } from "./upload-transport";

/** Why the file cannot be stored, before anything is sent; `null` when it can. */
export function fileProblem(file: File): string | null {
  if (normalizeDocumentMime(file.type, file.name) === null) return FORMAT_ERROR;
  if (file.size === 0) return EMPTY_ERROR;
  if (file.size > DOCUMENT_MAX_BYTES) return TOO_LARGE_ERROR;
  return null;
}

/** Stores one file: ① checks ② SHA-256 ③ prepare ④ PUT ⑤ complete. Never throws. */
export async function uploadDocument(file: File, options: UploadOptions): Promise<UploadResult> {
  const problem = fileProblem(file);
  if (problem) return { outcome: "error", message: problem };
  try {
    options.onState?.("hashing");
    const sha256 = await sha256Hex(file);

    const prepareBody: PrepareRequest = {
      sha256,
      mime: file.type,
      byteSize: file.size,
      originalName: file.name,
      source: options.source,
      mailAttachmentOnly: options.mailAttachmentOnly,
    };
    const prepared = await postJson<PrepareResponse>("/api/documents/prepare", prepareBody);
    if (prepared.kind === "duplicate") {
      return { outcome: "duplicate", documentId: prepared.documentId };
    }

    options.onState?.("uploading");
    const put = await send(prepared.url, {
      method: prepared.method,
      headers: prepared.headers,
      body: file,
      credentials: "same-origin",
    });
    if (!put.ok) throw new UploadFailure(await errorOf(put, PUT_ERROR));

    options.onState?.("registering");
    const completeBody: CompleteRequest = {
      key: prepared.key,
      sha256,
      mime: prepared.mime,
      byteSize: file.size,
      originalName: file.name,
      source: options.source,
      mailAttachmentOnly: options.mailAttachmentOnly,
      kind: options.kind ?? null,
      supersedesId: options.supersedesId ?? null,
      emailOriginalId: options.emailOriginalId ?? null,
      reason: options.reason ?? null,
      link: options.link ?? null,
    };
    const completed = await postJson<CompleteResponse>("/api/documents/complete", completeBody);
    return {
      outcome: completed.duplicate ? "duplicate" : "saved",
      documentId: completed.documentId,
      ...(completed.items ? { items: completed.items } : {}),
    };
  } catch (error) {
    return {
      outcome: "error",
      message: error instanceof UploadFailure ? error.message : SERVER_ERROR,
    };
  }
}

export interface UploadManyOptions extends Omit<UploadOptions, "onState"> {
  /** The state of `files[index]`. */
  onState?: (index: number, state: UploadState) => void;
  /** `files[index]` is done (before the next one starts). */
  onResult?: (index: number, result: UploadResult) => void;
}

/** Stores the files one after another; the results are in the order of `files`. */
export async function uploadDocuments(
  files: readonly File[],
  options: UploadManyOptions,
): Promise<UploadResult[]> {
  const { onState, onResult, ...shared } = options;
  const results: UploadResult[] = [];
  for (const [index, file] of files.entries()) {
    const result = await uploadDocument(file, {
      ...shared,
      onState: (state) => onState?.(index, state),
    });
    results.push(result);
    onResult?.(index, result);
  }
  return results;
}
