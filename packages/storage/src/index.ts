import { loadRootEnv } from "@niho-finance/db";
import { documentStorageConfig } from "./config";
import { composeDocumentStorage } from "./compose";
import { createGcsDocumentStorage, createGcsStagingStorage } from "./gcs";
import { createLocalDocumentStorage, createLocalStagingStorage } from "./local";
import type { DocumentStorage, StagingStorage } from "./types";

export {
  FILE_RESPONSE_HEADERS,
  StoredFileExistsError,
  StoredFileNotFoundError,
  StoredFileTooLargeError,
  type DocumentStorage,
  type StagingStorage,
  type UploadTarget,
} from "./types";

export interface EvidenceStorages {
  /** 保管: the evidence bucket (retention, no delete). */
  kept: DocumentStorage;
  /** 仮置き (13 §4.2); `null` when no staging bucket is set. */
  staging: StagingStorage | null;
  /** What the screens and jobs use: reads look in both, writes go to `kept`. */
  documents: DocumentStorage;
}

const globalForStorage = globalThis as typeof globalThis & {
  __nihoFinanceEvidenceStorages?: EvidenceStorages;
};

/**
 * The storages chosen by the environment (`documentStorageConfig`: GCS when
 * `NIHO_FINANCE_DOCUMENTS_BUCKET` is set, a local folder otherwise), one set per process. Production
 * (`NIHO_FINANCE_ENV=prod`) requires an explicit choice of the local folder.
 */
export function getEvidenceStorages(): EvidenceStorages {
  const cached = globalForStorage.__nihoFinanceEvidenceStorages;
  if (cached) return cached;
  loadRootEnv();
  const config = documentStorageConfig(process.env);
  const kept =
    config.kind === "gcs"
      ? createGcsDocumentStorage({ bucket: config.bucket })
      : createLocalDocumentStorage();
  const staging =
    config.kind === "local"
      ? createLocalStagingStorage()
      : config.stagingBucket
        ? createGcsStagingStorage({ bucket: config.stagingBucket })
        : null;
  const storages = { kept, staging, documents: composeDocumentStorage(kept, staging) };
  globalForStorage.__nihoFinanceEvidenceStorages = storages;
  return storages;
}

/** The storage of evidence files, wherever a photo is at the moment (`EvidenceStorages.documents`). */
export function getDocumentStorage(): DocumentStorage {
  return getEvidenceStorages().documents;
}
