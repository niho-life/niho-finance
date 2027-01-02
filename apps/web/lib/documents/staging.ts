import {
  getPrismaClient,
  getStagedFile,
  listStagedFiles,
  recordDiscardedFile,
  recordKeptDocument,
  removeIfUnregistered,
  type PrismaClient,
  type StagedFile,
} from "@niho-finance/db";
import { JOB_ACTOR } from "@/lib/jobs/run";
import { logEvent } from "@/lib/log";
import {
  getEvidenceStorages,
  StoredFileExistsError,
  type EvidenceStorages,
  type StagingStorage,
} from "@niho-finance/storage";
import { sha256Hex } from "@niho-finance/storage/save";

/*
 * 仮置きの写真 (13-documents §4.2): copying the used ones to the evidence bucket and deleting the
 * cancelled ones. Every step can stop anywhere and be done again from the start.
 */

type Storages = Pick<EvidenceStorages, "kept"> & { staging: StagingStorage };

/** Photos handled in one run, for each of the two jobs. */
const RUN_LIMIT = 50;

async function readVerified(
  storage: EvidenceStorages["kept"],
  file: StagedFile,
  place: string,
): Promise<Uint8Array> {
  const bytes = await storage.read(file.storageKey);
  if (sha256Hex(bytes) !== file.sha256) {
    throw new Error(`${place}の写真の SHA-256 が記録と合いません（証憑 ${file.id}）`);
  }
  return bytes;
}

/**
 * Copies a used photo to the evidence bucket. The staged one is deleted only after the copy was read
 * back with the same SHA-256; when anything does not match, nothing is deleted.
 */
async function keepPhoto(prisma: PrismaClient, storages: Storages, file: StagedFile) {
  const { kept, staging } = storages;
  if (!(await kept.stat(file.storageKey))) {
    const bytes = await readVerified(staging, file, "仮置き");
    try {
      await kept.write(file.storageKey, bytes, file.mime);
    } catch (error) {
      // Another run wrote it in the meantime: the check below reads what is there.
      if (!(error instanceof StoredFileExistsError)) throw error;
    }
  }
  await readVerified(kept, file, "保管用");
  await staging.remove(file.storageKey);
  await recordKeptDocument(prisma, file.id, { actor: JOB_ACTOR });
}

async function settle(prisma: PrismaClient, storages: Storages, file: StagedFile) {
  if (file.staging === "keeping") await keepPhoto(prisma, storages, file);
  if (file.staging === "discarding") {
    await storages.staging.remove(file.storageKey);
    await recordDiscardedFile(prisma, file.id);
  }
}

/** The job (every 5 minutes): one photo that fails does not stop the others. */
export async function settleStagedPhotos(
  prisma: PrismaClient,
  { kept, staging }: Pick<EvidenceStorages, "kept" | "staging"> = getEvidenceStorages(),
  limit = RUN_LIMIT,
) {
  if (!staging) return { skipped: true };
  const files = [
    ...(await listStagedFiles(prisma, "discarding", limit)),
    ...(await listStagedFiles(prisma, "keeping", limit)),
  ];
  const errors: string[] = [];
  const done = { kept: 0, discarded: 0 };
  for (const file of files) {
    const outcome = file.staging === "keeping" ? "kept" : "discarded";
    try {
      await settle(prisma, { kept, staging }, file);
      done[outcome] += 1;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  return {
    ok: errors.length === 0,
    ...done,
    failed: errors.length,
    ...(errors.length > 0 ? { error: errors.slice(0, 3).join(" / ") } : {}),
  };
}

/** Deletes a photo right after its cancel; when that fails, the job does it. */
export async function deleteDiscardedPhoto(documentId: string): Promise<void> {
  try {
    const { kept, staging } = getEvidenceStorages();
    if (!staging) return;
    const prisma = getPrismaClient();
    const file = await getStagedFile(prisma, documentId);
    if (file?.staging === "discarding") await settle(prisma, { kept, staging }, file);
  } catch {
    logEvent("WARNING", "document.discard_photo_failed", { documentId });
  }
}

/**
 * Deletes an uploaded photo that no document took (the same photo is stored already, or a check
 * failed). A photo that a document has is never touched. Failing changes nothing for the caller.
 */
export async function removeUnusedPhoto(key: string): Promise<void> {
  try {
    const { staging } = getEvidenceStorages();
    if (!staging) return;
    await removeIfUnregistered(getPrismaClient(), key, () => staging.remove(key));
  } catch {
    logEvent("WARNING", "document.unused_photo_failed", {});
  }
}
