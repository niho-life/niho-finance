import {
  claimDocumentReading,
  failQueuedDocumentReading,
  finishDocumentReading,
  getPrismaClient,
  queueDocumentReading,
  todayInJapan,
  type DocumentReadingFailure,
} from "@niho-finance/db";
import { EVIDENCE_MAIL_MIME, isReadableMime } from "@niho-finance/reader";
import { after } from "next/server";
import { appEnv } from "@/lib/env";
import { enqueueJob, taskQueueConfig } from "@/lib/jobs/enqueue";
import { JOB_ACTOR } from "@/lib/jobs/run";
import { logEvent } from "@/lib/log";
import { getAutoReader, readerStatus } from "./config";
import { logReadingFailure } from "./failure";
import { japanMonthRange } from "./month";
import { readWithLease } from "./read-document";

export const AUTO_READ_JOB_PATH = "/api/jobs/read-document";
const QUEUE_ERROR = "読み取りを開始できませんでした。手動で読み取れます";
const NOT_CONFIGURED = "自動読み取りは設定されていません";
const RUN_ERROR = "自動読み取りに失敗しました。手動で読み取れます";
// Haiku's maximum automatic input/output allowance, rounded up to USD 0.005.
const RESERVATION = 5_000_000n;
const ONE_CENT = 10_000_000n;

export type AutomaticReadResult =
  /** `skipped`: already claimed or read, voided, or over the monthly budget. */
  | { reading: "proposed" | "skipped" }
  | { reading: "failed"; failure: DocumentReadingFailure }
  /** Something other than the reading failed (the file, the database). */
  | { reading: "error" };

export async function automaticRead(documentId: string): Promise<AutomaticReadResult> {
  const db = getPrismaClient();
  const cents = appEnv().NIHO_FINANCE_AUTO_READ_BUDGET_CENTS;
  const reader = getAutoReader();
  if (!reader || !cents) {
    await failQueuedDocumentReading(db, documentId, NOT_CONFIGURED);
    const failure = { code: "not_configured", httpStatus: null } as const;
    logReadingFailure(documentId, "automatic", failure);
    return { reading: "failed", failure };
  }
  const lease = await claimDocumentReading(db, documentId, {
    ...japanMonthRange(todayInJapan()),
    limit: BigInt(cents) * ONE_CENT,
    reservation: RESERVATION,
  });
  if (!lease) return { reading: "skipped" };
  let reason: string | null = null;
  try {
    const { failure } = await readWithLease(documentId, JOB_ACTOR, reader, lease);
    const fallback = await db.documentEmail.findUnique({
      where: { documentId, readAsMessage: false },
      select: {
        attachments: {
          where: { document: { status: { not: "voided" } } },
          select: { document: { select: { id: true, mime: true } } },
        },
      },
    });
    for (const { document } of fallback?.attachments ?? []) {
      await scheduleAutomaticReading(document.id, document.mime);
    }
    return failure ? { reading: "failed", failure } : { reading: "proposed" };
  } catch (error) {
    reason = RUN_ERROR;
    // The kind of the error only: its message can hold a path or a value.
    logEvent("ERROR", "document.auto_read_failed", {
      documentId,
      error: error instanceof Error ? error.name : "unknown",
    });
    return { reading: "error" };
  } finally {
    await finishDocumentReading(db, documentId, lease, reason);
  }
}

export function automaticReadingEnabled() {
  return Boolean(appEnv().NIHO_FINANCE_AUTO_READ_BUDGET_CENTS && readerStatus().enabled);
}

/** Record the intent before returning the saved file. Only provider work runs after the response. */
export async function scheduleAutomaticReading(documentId: string, mime: string): Promise<boolean> {
  if (!isReadableMime(mime) && mime !== EVIDENCE_MAIL_MIME) return false;
  if (!automaticReadingEnabled()) return false;
  const env = appEnv();
  const db = getPrismaClient();
  try {
    if (!(await queueDocumentReading(db, documentId))) return false;
    after(async () => {
      try {
        const queue = taskQueueConfig(env);
        if (queue) {
          await enqueueJob(queue, { path: AUTO_READ_JOB_PATH, body: { documentId } });
        } else if (env.NIHO_FINANCE_ENV === "local") {
          await automaticRead(documentId);
        } else {
          await failQueuedDocumentReading(db, documentId, QUEUE_ERROR);
        }
      } catch {
        await failQueuedDocumentReading(db, documentId, QUEUE_ERROR);
        logEvent("ERROR", "document.auto_read_dispatch_failed", { documentId });
      }
    });
    return true;
  } catch {
    logEvent("ERROR", "document.auto_read_queue_failed", { documentId });
    return false;
  }
}
