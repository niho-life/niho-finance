import {
  CARD_LINK_ERROR,
  claimScheduledDocumentMail,
  holdScheduledDocumentMail,
  closeStalledDocumentMail,
  finishScheduledDocumentMail,
  readDocumentMailSchedule,
} from "@niho-finance/db";
import { deliverReviewedInvoiceMail } from "@/app/(app)/invoices/_lib/mail";
import { deliverReceiptMail } from "@/app/(app)/invoices/_lib/receipt-mail";
import { randomUUID } from "node:crypto";
import { mailSource } from "../mail";
import { JOB_ACTOR, type JobContext } from "./run";

const JOB_LIMIT = 50;
const JOB_BUDGET_MS = 4 * 60 * 1000;

export async function scheduledDocumentMailJob({ prisma, startedAt }: JobContext) {
  const options = { actor: JOB_ACTOR };
  const stalled = await closeStalledDocumentMail(prisma, startedAt, options);
  let sent = 0;
  let failed = 0;
  for (
    let count = 0;
    count < JOB_LIMIT && Date.now() < startedAt.getTime() + JOB_BUDGET_MS;
    count++
  ) {
    const source = await mailSource("customer", { db: prisma });
    if (source.mode === "stopped") {
      await holdScheduledDocumentMail(prisma, new Date(), options);
      break;
    }
    const row = await claimScheduledDocumentMail(prisma, new Date(), startedAt);
    if (!row) break;
    let failure: string | undefined;
    try {
      const snapshot = readDocumentMailSchedule(row);
      const review = {
        source,
        key: row.failure === "mail_sender" ? randomUUID() : row.id,
        pdfDocumentId: row.pdfDocumentId,
        schedule: { id: row.id, files: snapshot.files },
      };
      const result = row.invoiceId
        ? await deliverReviewedInvoiceMail(
            prisma,
            row.invoiceId,
            { ...review, review: { mode: "unsent" } },
            snapshot.mail,
            options,
          )
        : await deliverReceiptMail(prisma, row.receiptId!, review, snapshot.mail, JOB_ACTOR);
      if (result.status !== "sent")
        failure =
          result.status === "retryable" && result.senderRetry
            ? "mail_sender"
            : result.status === "retryable" && result.message === CARD_LINK_ERROR
              ? "card_link"
              : result.status === "retryable" && result.pageFailure
                ? "invoice_page"
                : result.status;
    } catch {
      failure = "check_delivery";
    }
    await finishScheduledDocumentMail(
      prisma,
      row,
      { sent: failure === undefined, failure },
      options,
    );
    if (failure === "mail_sender") continue;
    if (failure) failed++;
    else sent++;
  }
  return { sent, failed, stalled };
}
