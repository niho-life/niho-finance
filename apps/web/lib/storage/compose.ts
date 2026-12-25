import { fileBytesResponse } from "./response";
import { StoredFileNotFoundError, type DocumentStorage, type StagingStorage } from "./types";

/**
 * One storage over 保管 and 仮置き (13-documents §4.2), so that callers need not know where a photo
 * is. A photo only ever moves from staging to the evidence bucket (written there before it is
 * removed here), so looking in the evidence bucket once more finds what moved in between. Writes
 * and uploads go to the evidence bucket.
 */
export function composeDocumentStorage(
  kept: DocumentStorage,
  staging: StagingStorage | null,
): DocumentStorage {
  if (!staging) return kept;
  const places = [kept, staging, kept];

  async function read(key: string): Promise<Uint8Array<ArrayBuffer>> {
    for (const place of places) {
      try {
        return await place.read(key);
      } catch (error) {
        if (!(error instanceof StoredFileNotFoundError)) throw error;
      }
    }
    throw new StoredFileNotFoundError(key);
  }

  return {
    kind: kept.kind,
    createUploadTarget: (input) => kept.createUploadTarget(input),
    write: (key, bytes, mime) => kept.write(key, bytes, mime),
    async stat(key) {
      for (const place of places) {
        const info = await place.stat(key);
        if (info) return info;
      }
      return null;
    },
    read,
    async fileResponse(key, options) {
      if (await kept.stat(key)) return kept.fileResponse(key, options);
      // Never a URL of the staging bucket: the photo may be moved before the browser follows it.
      return fileBytesResponse(await read(key), options);
    },
  };
}
