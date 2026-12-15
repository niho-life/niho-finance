import {
  finishReceiptMail,
  getReceiptPdfData,
  reserveReceiptMail,
  type Db,
  type invoiceMailSchema,
} from "@niho-finance/db";
import { sendMail } from "@/lib/mail";
import { receiptPdfFileNames } from "@/lib/pdf/receipt";
import { receiptPdfBytes } from "./issued-receipt-pdf";
import type { InvoiceMailOutcome } from "./mail";

export async function deliverReceiptMail(
  db: Db,
  id: string,
  review: { key: string; pdfDocumentId: string | null },
  mail: ReturnType<typeof invoiceMailSchema.parse>,
  actor: string,
): Promise<InvoiceMailOutcome> {
  const row = await db.receipt.findUnique({ where: { id }, select: { invoiceId: true } });
  const detail = row ? await getReceiptPdfData(db, row.invoiceId, { receiptId: id }) : null;
  if (!detail || detail.receipt.voided || detail.receipt.pdfDocumentId !== review.pdfDocumentId) {
    return { status: "unavailable" };
  }
  const reserve = await reserveReceiptMail(db, id, review.key, {
    actor,
    pdfDocumentId: review.pdfDocumentId,
    to: mail.to.join(", "),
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
  try {
    content = Buffer.from(await receiptPdfBytes(db, detail));
  } catch {
    return finish("failed", { status: "retryable", message: "PDF を用意できませんでした" });
  }
  try {
    const sent = await sendMail({
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      prefixSubject: false,
      trackDelivery: true,
      attachments: [
        {
          filename: receiptPdfFileNames(detail).utf8FileName,
          content,
          contentType: "application/pdf",
        },
      ],
    });
    if (!sent.ok) {
      if (sent.deliveryFailure === "before_smtp" || sent.deliveryFailure === "smtp_rejected") {
        return finish("failed", {
          status: "retryable",
          message: "宛先とメール設定を確認してください",
        });
      }
      return finish("uncertain", { status: "uncertain" });
    }
    if (sent.transport === "log") return finish("failed", { status: "logged" });
    const confirmed = await finishReceiptMail(
      db,
      id,
      review.key,
      { status: "succeeded", to: mail.to.join(", "), subject: mail.subject },
      { actor },
    );
    return { status: confirmed ? "sent" : "uncertain" };
  } catch {
    return finish("uncertain", { status: "uncertain" });
  }
}
