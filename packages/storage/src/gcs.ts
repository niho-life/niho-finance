import type { Bucket, File } from "@google-cloud/storage";
import { DOCUMENT_MAX_BYTES } from "@niho-finance/ledger";
import { contentDisposition, isSafeDocumentKey, isSafeLibraryKey } from "./keys";
import {
  FILE_RESPONSE_HEADERS,
  StoredFileExistsError,
  StoredFileNotFoundError,
  StoredFileTooLargeError,
  type DocumentStorage,
  type StagingStorage,
  type UploadTarget,
} from "./types";

/**
 * GCS storage for production (`NIHO_FINANCE_DOCUMENTS_BUCKET`, 13-documents §6). Authentication is ADC
 * (the Cloud Run service account; signing goes through IAM signBlob). The bucket keeps versions and
 * a retention policy, and the service account cannot delete objects (S8). The client library is
 * loaded on first use, so local development never loads it.
 */

/** Signed upload (PUT) URLs: 15 minutes, `Content-Type` fixed. */
const UPLOAD_URL_SECONDS = 15 * 60;
/** Signed download (GET) URLs: 10 minutes. */
const READ_URL_SECONDS = 10 * 60;

export interface GcsDocumentStorageOptions {
  library?: boolean;
  maxBytes?: number;
  /** `NIHO_FINANCE_DOCUMENTS_BUCKET` */
  bucket: string;
  now?: () => Date;
  /**
   * The bucket client. Defaults to `new Storage().bucket(bucket)` with ADC, loaded on first use;
   * tests pass a client with fictional credentials (signing works offline).
   */
  bucketClient?: () => Bucket | Promise<Bucket>;
  /** Signed into the upload URL and sent by the browser. */
  uploadHeaders?: Record<string, string>;
}

/** HTTP status of a GCS API error (404 missing, 412 precondition failed). */
function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "number" ? code : undefined;
}

type FileOf = (key: string) => Promise<File>;

function bucketFiles(options: GcsDocumentStorageOptions): FileOf {
  let bucket: Promise<Bucket> | undefined;
  return async (key) => {
    if (!(options.library ? isSafeLibraryKey : isSafeDocumentKey)(key))
      throw new RangeError(`unsafe document key "${key}"`);
    bucket ??= options.bucketClient
      ? Promise.resolve(options.bucketClient())
      : import("@google-cloud/storage").then(({ Storage }) => new Storage().bucket(options.bucket));
    return (await bucket).file(key);
  };
}

/**
 * The staging bucket (`NIHO_FINANCE_EVIDENCE_STAGING_BUCKET`, 13 §4.2): no retention policy and no
 * versions, so a removed photo is gone. An upload URL cannot replace a photo that is already there
 * (generation 0 is part of the signature).
 */
export function createGcsStagingStorage(options: GcsDocumentStorageOptions): StagingStorage {
  const fileOf = bucketFiles(options);
  return {
    ...createGcsDocumentStorage({
      ...options,
      uploadHeaders: { "x-goog-if-generation-match": "0" },
    }),
    async remove(key) {
      await (await fileOf(key)).delete({ ignoreNotFound: true });
    },
  };
}

export function createGcsDocumentStorage(options: GcsDocumentStorageOptions): DocumentStorage {
  const clock = options.now ?? (() => new Date());
  const fileOf = bucketFiles(options);

  async function stat(key: string): Promise<{ byteSize: number } | null> {
    try {
      const [metadata] = await (await fileOf(key)).getMetadata();
      return { byteSize: Number(metadata.size ?? 0) };
    } catch (error) {
      if (statusOf(error) === 404) return null;
      throw error;
    }
  }

  return {
    kind: "gcs",
    async createUploadTarget({ key, mime }): Promise<UploadTarget> {
      const expiresAt = new Date(clock().getTime() + UPLOAD_URL_SECONDS * 1000);
      const [url] = await (
        await fileOf(key)
      ).getSignedUrl({
        version: "v4",
        action: "write",
        expires: expiresAt,
        contentType: mime,
        ...(options.uploadHeaders ? { extensionHeaders: options.uploadHeaders } : {}),
      });
      const headers = { "Content-Type": mime, ...options.uploadHeaders };
      return { url, method: "PUT", headers, expiresAt };
    },
    stat,
    async read(key): Promise<Uint8Array<ArrayBuffer>> {
      const info = await stat(key);
      if (!info) throw new StoredFileNotFoundError(key);
      if (info.byteSize > (options.maxBytes ?? DOCUMENT_MAX_BYTES))
        throw new StoredFileTooLargeError(key);
      try {
        const [contents] = await (await fileOf(key)).download();
        return new Uint8Array(contents);
      } catch (error) {
        // Moved out of the staging bucket since `stat`.
        if (statusOf(error) === 404) throw new StoredFileNotFoundError(key);
        throw error;
      }
    },
    async write(key, bytes, mime): Promise<void> {
      if (bytes.byteLength > (options.maxBytes ?? DOCUMENT_MAX_BYTES))
        throw new StoredFileTooLargeError(key);
      try {
        // Generation 0 = "only if there is no object yet": a stored file is never replaced.
        await (
          await fileOf(key)
        ).save(bytes, {
          contentType: mime,
          resumable: false,
          preconditionOpts: { ifGenerationMatch: 0 },
        });
      } catch (error) {
        if (statusOf(error) === 412) throw new StoredFileExistsError(key);
        throw error;
      }
    },
    async fileResponse(key, { mime, filename, inline }): Promise<Response> {
      const [url] = await (
        await fileOf(key)
      ).getSignedUrl({
        version: "v4",
        action: "read",
        expires: clock().getTime() + READ_URL_SECONDS * 1000,
        responseDisposition: contentDisposition(
          inline === false || mime === "message/rfc822" ? "attachment" : "inline",
          filename,
        ),
        responseType: mime,
      });
      return new Response(null, {
        status: 302,
        headers: { ...FILE_RESPONSE_HEADERS, Location: url },
      });
    },
  };
}
