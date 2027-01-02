import { LIBRARY_MAX_BYTES } from "@niho-finance/db/library-rules";
import path from "node:path";
import { findRepoRoot, loadRootEnv } from "@niho-finance/db";
import { createGcsStagingStorage } from "./gcs";
import { createLocalStagingStorage } from "./local";
import type { StagingStorage } from "./types";

export function getLibraryStorage(): StagingStorage | null {
  loadRootEnv();
  const env = process.env;
  const bucket = env.NIHO_FINANCE_LIBRARY_BUCKET?.trim();
  if (bucket) {
    if (
      bucket === env.NIHO_FINANCE_DOCUMENTS_BUCKET?.trim() ||
      bucket === env.NIHO_FINANCE_EVIDENCE_STAGING_BUCKET?.trim()
    )
      return null;
    return createGcsStagingStorage({ bucket, library: true, maxBytes: LIBRARY_MAX_BYTES });
  }
  if (
    env.NIHO_FINANCE_STORAGE === "gcs" ||
    env.NIHO_FINANCE_DOCUMENTS_BUCKET ||
    (env.NIHO_FINANCE_ENV === "prod" && env.NIHO_FINANCE_STORAGE !== "local")
  )
    return null;
  const rootDir = env.NIHO_FINANCE_STORAGE_DIR
    ? path.dirname(env.NIHO_FINANCE_STORAGE_DIR)
    : path.join(/* turbopackIgnore: true */ findRepoRoot() ?? process.cwd(), "storage");
  return createLocalStagingStorage({ rootDir, library: true, maxBytes: LIBRARY_MAX_BYTES });
}
