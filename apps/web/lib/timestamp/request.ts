/** Sending photos to the timestamp service (13-documents §4.3). */
import {
  claimTimestampRequest,
  listTimestampWaiting,
  recordTimestampSend,
  todayInJapan,
  type PrismaClient,
  type TimestampClaim,
} from "@niho-finance/db";
import { extensionForMime } from "@niho-finance/ledger";
import { logEvent } from "@/lib/log";
import { mailSource, sendMail } from "@/lib/mail";
import { getDocumentStorage } from "@niho-finance/storage";
import { sha256Hex } from "@niho-finance/storage/save";
import type { DocumentStorage } from "@niho-finance/storage/types";
import type { TimestampConfig } from "./config";

export interface TimestampSending {
  config: TimestampConfig;
  actor: string;
  storage?: DocumentStorage;
  send?: typeof sendMail;
  now?: () => Date;
}

export type TimestampSendOutcome =
  "sent" | "failed" | "unknown" | Extract<TimestampClaim, { claimed: false }>["reason"];

/**
 * One photo, one mail. The request is recorded before the mail goes out, so that a stop anywhere
 * never sends the same photo twice by itself.
 */
export async function requestTimestamp(
  prisma: PrismaClient,
  documentId: string,
  {
    config,
    actor,
    storage = getDocumentStorage(),
    send = sendMail,
    now = () => new Date(),
    again = false,
  }: TimestampSending & { again?: boolean },
): Promise<TimestampSendOutcome> {
  const claim = await claimTimestampRequest(prisma, documentId, {
    ...config,
    actor,
    now: now(),
    again,
  });
  if (!claim.claimed) return claim.reason;
  const { file } = claim;
  let content: Buffer;
  try {
    content = Buffer.from(await storage.read(file.storageKey));
    if (sha256Hex(content) !== file.sha256) throw new Error("the stored photo has changed");
  } catch (error) {
    await recordTimestampSend(prisma, claim.id, "failed", {
      actor,
      problem: "写真を読み出せませんでした",
    });
    throw error;
  }
  const day = todayInJapan(file.uploadedAt).replaceAll("-", "");
  const result = await send({
    to: [config.address],
    subject: "タイムスタンプの依頼",
    text: "添付の書類にタイムスタンプを付けてください。",
    attachments: [
      {
        filename: `receipt-${day}.${extensionForMime(file.mime) ?? "bin"}`,
        content,
        contentType: file.mime,
      },
    ],
    trackDelivery: true,
  });
  if (result.ok) {
    await recordTimestampSend(prisma, claim.id, "sent", { actor });
    return "sent";
  }
  // Only a refusal before delivery is safe to send again.
  const outcome = result.deliveryFailure === "smtp_unknown" ? "unknown" : "failed";
  await recordTimestampSend(prisma, claim.id, outcome, {
    actor,
    problem: "メールを送れませんでした",
  });
  logEvent("WARNING", "document.timestamp_send_failed", { documentId, outcome });
  return outcome;
}

/** The job: every waiting photo, oldest first, while the month's allowance lasts. */
export async function requestWaitingTimestamps(prisma: PrismaClient, sending: TimestampSending) {
  const counts = { sent: 0, failed: 0 };
  // A stopped sender would use up every photo's attempts, so the photos wait for it instead.
  if ((await mailSource("internal", { db: prisma })).mode === "stopped") return counts;
  for (const file of await listTimestampWaiting(prisma, sending.config.from)) {
    try {
      const outcome = await requestTimestamp(prisma, file.documentId, sending);
      if (outcome === "quota") break;
      if (outcome === "sent") counts.sent++;
      if (outcome === "failed" || outcome === "unknown") {
        counts.failed++;
        // A mail server that refuses one mail will refuse the next one too.
        break;
      }
    } catch {
      logEvent("ERROR", "document.timestamp_request_failed", { documentId: file.documentId });
      counts.failed++;
      break;
    }
  }
  return counts;
}
