import {
  finishReceiptMail,
  getReceiptPdfDataById,
  matchDocumentMailAttachments,
  reserveReceiptMail,
  type Db,
  type invoiceMailSchema,
} from "@niho-finance/db";
import { sendCustomerMail } from "./customer-mail";
import { receiptPdfFileNames } from "@/lib/pdf/receipt";
import { extraMailFiles, type ScheduledDelivery } from "./extra-mail-files";
import { receiptPdfBytes } from "./issued-receipt-pdf";
import type { MailSource } from "@/lib/mail/source";
import type { InvoiceMailOutcome } from "./mail";

export async function deliverReceiptMail(
  db: Db,
  id: string,
  review: {
    key: string;
    source?: MailSource;
    pdfDocumentId: string | null;
    attachmentIds?: string[];
    schedule?: ScheduledDelivery;
    retryId?: string;
  },
  mail: ReturnType<typeof invoiceMailSchema.parse>,
  actor: string,
): Promise<InvoiceMailOutcome> {
  const detail = await getReceiptPdfDataById(db, id);
  if (
    !detail ||
    detail.receipt.voided ||
    (detail.receipt.pdfDocumentId !== review.pdfDocumentId &&
      !(review.schedule && review.pdfDocumentId === null))
  ) {
    return { status: "unavailable" };
  }
  const files = await matchDocumentMailAttachments(db, { receiptId: id }, review.attachmentIds);
  if (!files) return { status: "unavailable" };
  const reserve = await reserveReceiptMail(db, id, review.key, {
    actor,
    retryId: review.retryId,
    pdfDocumentId: review.pdfDocumentId,
    to: mail.to.join(", "),
    attachmentIds: review.schedule ? undefined : files.map(({ id }) => id),
    scheduleId: review.schedule?.id,
  });
  if (reserve === "sent") return { status: "already_sent" };
  if (reserve === "pending") return { status: "uncertain" };
  if (reserve === "used" || reserve === "changed") return { status: "unavailable" };

  async function finish(status: "failed" | "uncertain", outcome: InvoiceMailOutcome) {
    return (await finishReceiptMail(db, id, review.key, { status }, { actor }))
      ? outcome
      : { status: "uncertain" as const };
  }

  let content: Buffer;
  let extra: Awaited<ReturnType<typeof extraMailFiles>>;
  try {
    content = Buffer.from(await receiptPdfBytes(db, detail));
    extra = await extraMailFiles(review.schedule?.files ?? files);
  } catch {
    return finish("failed", { status: "retryable", message: "PDF を用意できませんでした" });
  }
  try {
    const sent = await sendCustomerMail(
      db,
      { receiptId: id },
      {
        to: mail.to,
        cc: mail.cc,
        subject: mail.subject,
        text: mail.text,
        attachments: [
          {
            filename: receiptPdfFileNames(detail).utf8FileName,
            content,
            contentType: "application/pdf",
          },
          ...extra,
        ],
      },
      actor,
      review.key,
      review.source,
    );
    if (!sent.ok) {
      if (sent.deliveryFailure === "before_smtp" || sent.deliveryFailure === "smtp_rejected") {
        return finish("failed", {
          status: "retryable",
          senderRetry: sent.category === "auth" || sent.category === "stopped",
          message: sent.category ? sent.error : "宛先とメール設定を確認してください",
        });
      }
      return finish("uncertain", {
        status: "uncertain",
        ...(sent.category && { message: sent.error }),
      });
    }
    if (sent.transport === "log") return finish("failed", { status: "logged" });
    const confirmed = await finishReceiptMail(
      db,
      id,
      review.key,
      {
        status: "succeeded",
        to: mail.to.join(", "),
        subject: mail.subject,
        cc: mail.cc,
        attachments: (review.schedule?.files ?? files).map(({ filename }) => filename),
      },
      { actor },
    );
    return { status: confirmed ? "sent" : "uncertain" };
  } catch {
    return finish("uncertain", { status: "uncertain" });
  }
}
