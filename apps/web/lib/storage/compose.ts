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
    async read(key) {
      for (const place of places) {
        try {
          return await place.read(key);
        } catch (error) {
          if (!(error instanceof StoredFileNotFoundError)) throw error;
        }
      }
      throw new StoredFileNotFoundError(key);
    },
    async fileResponse(key, options) {
      const inStaging = !(await kept.stat(key)) && (await staging.stat(key));
      return (inStaging ? staging : kept).fileResponse(key, options);
    },
  };
}
