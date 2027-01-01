import { z } from "zod";

/*
 * Which storage keeps the evidence files (13-documents §6), from the environment. Pure, so that
 * the choice can be tested without touching a disk or GCS.
 */

export type DocumentStorageConfig =
  | { kind: "local" }
  /** `stagingBucket`: 仮置き (13 §4.2); without one, photos go straight to `bucket`. */
  | { kind: "gcs"; bucket: string; stagingBucket?: string };

const blankToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const storageEnvironmentSchema = z.object({
  /** `local` / `gcs`. Unset: `gcs` when a documents bucket is set, `local` otherwise. */
  NIHO_FINANCE_STORAGE: z.preprocess(blankToUndefined, z.enum(["local", "gcs"]).optional()),
  /** The evidence bucket; `scripts/deploy.sh` (S8) sets it on Cloud Run. */
  NIHO_FINANCE_DOCUMENTS_BUCKET: z.preprocess(blankToUndefined, z.string().trim().optional()),
  /** The staging bucket (13 §4.2); optional. */
  NIHO_FINANCE_EVIDENCE_STAGING_BUCKET: z.preprocess(
    blankToUndefined,
    z.string().trim().optional(),
  ),
  NIHO_FINANCE_ENV: z.preprocess(blankToUndefined, z.string().optional()),
});

/**
 * The storage for `env`. Throws when GCS has no bucket, and in production
 * (`NIHO_FINANCE_ENV=prod`) when the local folder was not explicitly selected.
 */
export function documentStorageConfig(
  env: Readonly<Record<string, string | undefined>>,
): DocumentStorageConfig {
  const parsed = storageEnvironmentSchema.parse(env);
  const bucket = parsed.NIHO_FINANCE_DOCUMENTS_BUCKET;
  const kind = parsed.NIHO_FINANCE_STORAGE ?? (bucket ? "gcs" : "local");
  if (kind === "gcs") {
    if (!bucket) throw new Error("NIHO_FINANCE_STORAGE=gcs needs NIHO_FINANCE_DOCUMENTS_BUCKET.");
    const stagingBucket = parsed.NIHO_FINANCE_EVIDENCE_STAGING_BUCKET;
    if (stagingBucket === bucket) {
      throw new Error(
        "NIHO_FINANCE_EVIDENCE_STAGING_BUCKET must not be NIHO_FINANCE_DOCUMENTS_BUCKET: photos are deleted from the staging bucket.",
      );
    }
    return { kind, bucket, ...(stagingBucket ? { stagingBucket } : {}) };
  }
  if (parsed.NIHO_FINANCE_ENV === "prod" && parsed.NIHO_FINANCE_STORAGE !== "local") {
    throw new Error(
      "NIHO_FINANCE_ENV=prod stores evidence files in GCS: set NIHO_FINANCE_DOCUMENTS_BUCKET (and leave NIHO_FINANCE_STORAGE unset or gcs).",
    );
  }
  return { kind };
}
