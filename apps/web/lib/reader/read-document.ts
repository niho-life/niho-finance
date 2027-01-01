import {
  DISCARDED_READING,
  claimDocumentReading,
  finishDocumentReading,
  getPrismaClient,
  getDocumentSplitContext,
  isDocumentDiscarded,
  saveDocumentSplitSuggestion,
  performDocumentReading,
  SettingsError,
  todayInJapan,
  type DocumentReadingResult,
} from "@niho-finance/db";
import { ReaderError, type ReaderProvider } from "@niho-finance/reader";
import { guessDocumentSplit } from "@/lib/documents/split";
import { JOB_ACTOR } from "@/lib/jobs/run";
import { logEvent } from "@/lib/log";
import { getDocumentStorage, StoredFileNotFoundError } from "@niho-finance/storage";
import { getNtaLookup, getReader } from "./config";
import { logReadingFailure } from "./failure";
import { shrinkImageForReading } from "./shrink-image";

const NOT_CONFIGURED = "読み取りは設定されていません";
const FILE_MISSING =
  "証憑のファイルが見つかりません。画面を読み込み直しても続くときは、差し替えてください";

/**
 * 読み取る (20-reader §5.1) as `actor`: the stored file goes to the provider and the number to the
 * registry (when the application ID is set); the proposal is stored on the document. A failed
 * reading is stored too and comes back as `status: "failed"`; what stops before the provider
 * (not configured, voided, unreadable format, missing file) throws a `SettingsError`.
 */
export async function readDocumentForActor(
  documentId: string,
  actor: string,
): Promise<DocumentReadingResult> {
  const prisma = getPrismaClient();
  let reader;
  try {
    reader = getReader();
  } catch (error) {
    // A recorded provider whose file cannot be read (development only).
    if (error instanceof ReaderError) throw new SettingsError(error.message);
    throw error;
  }
  if (!reader) throw new SettingsError(NOT_CONFIGURED);
  const lease = await claimDocumentReading(prisma, documentId);
  if (!lease) throw new SettingsError("証憑を読み取れません。処理中の場合は少し待ってください");
  try {
    const result = await readWithLease(documentId, actor, reader, lease);
    // A mail too large for a single request is released for individual reading.
    const fallback = await prisma.documentEmail.findUnique({
      where: { documentId, readAsMessage: false },
      select: {
        attachments: {
          where: { document: { status: { not: "voided" } } },
          select: { document: { select: { id: true, mime: true } } },
        },
      },
    });
    if (fallback?.attachments.length) {
      const { scheduleAutomaticReading } = await import("./automatic");
      for (const { document } of fallback.attachments)
        await scheduleAutomaticReading(document.id, document.mime);
    }
    return result;
  } finally {
    await finishDocumentReading(prisma, documentId, lease, null);
  }
}

export async function readWithLease(
  documentId: string,
  actor: string,
  reader: ReaderProvider,
  leaseId: string,
): Promise<DocumentReadingResult> {
  const storage = getDocumentStorage();
  try {
    const prisma = getPrismaClient();
    const sources = new Map<string, Uint8Array>();
    const result = await performDocumentReading(
      prisma,
      {
        reader,
        readFile: async (key) => {
          const bytes = await storage.read(key);
          sources.set(key, bytes);
          return bytes;
        },
        shrinkImage: shrinkImageForReading,
        registry: getNtaLookup(),
        today: todayInJapan(),
      },
      { documentId, leaseId },
      { actor },
    );
    if (result.failure) {
      logReadingFailure(documentId, actor === JOB_ACTOR ? "automatic" : "manual", result.failure);
    }
    try {
      const file = await getDocumentSplitContext(prisma, documentId);
      const original = file && sources.get(file.storageKey);
      if (file?.canSplit && original && !file.suggestion && !file.splitDismissedAt) {
        const guess = await guessDocumentSplit(original, file.mime);
        if (guess) await saveDocumentSplitSuggestion(prisma, documentId, guess, { actor });
      }
    } catch {
      logEvent("WARNING", "document.split_suggestion_failed", { documentId });
    }
    return result;
  } catch (error) {
    if (error instanceof StoredFileNotFoundError) {
      // Cancelled between the claim and the read: the photo is gone on purpose (13 §4.2).
      if (await isDocumentDiscarded(getPrismaClient(), documentId)) return DISCARDED_READING;
      throw new SettingsError(FILE_MISSING);
    }
    throw error;
  }
}
