import {
  CARD_LINK_ERROR,
  ensureInvoiceCardLink,
  saveIssuedPdf,
  syncInvoicePage,
  getInvoiceDetail,
  getReceiptPdfDataById,
  todayInJapan,
  type Db,
} from "@niho-finance/db";
import { INVOICE_DOC_TYPE_LABELS, invoiceNumberLabel } from "@niho-finance/ledger";
import { invoicePdfFileNames, renderInvoicePdf, toInvoicePdfData } from "@/lib/pdf/invoice";
import { receiptPdfFileNames, renderReceiptPdf } from "@/lib/pdf/receipt";
import { getDocumentStorage } from "@niho-finance/storage";
import { prepareDocument } from "@niho-finance/storage/save";

/**
 * Keeps the PDF of an issued document as evidence (18 §11, 03 §2.3: the copy of an issued invoice is
 * kept 7 years): the PDF drawn from the stored document becomes a 証憑 (`source = generated`; 請求書
 * → `invoice_out`, 見積書・納品書 → `other`) linked to the document (`attachInvoicePdf`). Best
 * effort, like the CSV of an import: the document is already issued, so a failure is logged and
 * the detail offers to save it again. Returns the document's id, or `null`.
 */
export async function prepareIssuedInvoice(db: Db, invoiceId: string, options: { actor: string }) {
  if (!(await ensureInvoiceCardLink(db, invoiceId, options).catch(() => false)))
    return { pdfDocumentId: null, error: CARD_LINK_ERROR };
  const pdfDocumentId = await saveInvoiceCopy(db, invoiceId, options);
  await syncInvoicePage(db, invoiceId, readFile).catch(() => undefined);
  return { pdfDocumentId, error: null };
}

export async function keepInvoicePdfAsDocument(
  db: Db,
  invoiceId: string,
  options: { actor: string },
): Promise<string | null> {
  return (await prepareIssuedInvoice(db, invoiceId, options)).pdfDocumentId;
}

async function saveInvoiceCopy(
  db: Db,
  invoiceId: string,
  options: { actor: string },
): Promise<string | null> {
  try {
    const detail = await getInvoiceDetail(db, invoiceId, { today: todayInJapan() });
    if (!detail || detail.status === "draft" || detail.status === "void") return null;
    if (detail.pdfDocumentId) return detail.pdfDocumentId;
    const bytes = await renderInvoicePdf(toInvoicePdfData(detail));
    const typeLabel = INVOICE_DOC_TYPE_LABELS[detail.docType];
    const register = await prepareDocument(
      db,
      {
        bytes,
        mime: "application/pdf",
        originalName: invoicePdfFileNames(detail).utf8FileName,
        kind: detail.docType === "invoice" ? "invoice_out" : "other",
        source: "generated",
        txnDate: detail.issueDate,
        amount: detail.total,
        // A partner deactivated since cannot be chosen on a document: its name is kept instead.
        partnerId: detail.recipient.partnerIsActive ? detail.recipient.partnerId : null,
        partnerName: detail.recipient.name,
        note: `${typeLabel} ${invoiceNumberLabel(detail.number)} の写し（発行した PDF）`,
      },
      options,
    );
    return await saveIssuedPdf(db, "invoice", invoiceId, options, register);
  } catch {
    console.error("[niho-finance] the issued PDF was not kept as a document");
    return null;
  }
}

/**
 * Keeps the PDF of an issued receipt as evidence (18 §15.3): the PDF drawn from the receipt's copies
 * becomes a 証憑 (`source = generated`, `other`, dated on the issue date, the amount and the partner,
 * 「領収書 RC-… の控え（発行した PDF）」) tied to the receipt, the invoice and its payments
 * (`attachReceiptPdf`). Best effort like the invoices' copy: the receipt is issued already, so a
 * failure is logged and the detail offers to save it again. Returns the document's id, or `null`.
 */
export async function keepReceiptPdfAsDocument(
  db: Db,
  input: { invoiceId?: string; receiptId: string },
  options: { actor: string },
): Promise<string | null> {
  try {
    const data = await getReceiptPdfDataById(db, input.receiptId);
    if (
      !data ||
      data.receipt.voided ||
      (input.invoiceId && data.receipt.invoiceId !== input.invoiceId)
    )
      return null;
    if (data.receipt.pdfDocumentId) return data.receipt.pdfDocumentId;
    const invoice = data.invoice
      ? await getInvoiceDetail(db, data.invoice.id, { today: todayInJapan() })
      : null;
    const recipientPartner = data.receipt.recipientPartnerId
      ? await db.partner.findFirst({
          where: { id: data.receipt.recipientPartnerId, isActive: true },
          select: { id: true },
        })
      : null;
    const bytes = await renderReceiptPdf(data);
    const register = await prepareDocument(
      db,
      {
        bytes,
        mime: "application/pdf",
        originalName: receiptPdfFileNames(data).utf8FileName,
        kind: "other",
        source: "generated",
        txnDate: data.receipt.transactionDate ?? data.receipt.issueDate,
        amount: data.receipt.amount,
        // A partner deactivated since cannot be chosen on a document: its name is kept instead.
        partnerId:
          recipientPartner?.id ??
          (invoice?.recipient.partnerIsActive
            ? invoice.recipient.partnerId
            : data.sale?.partner?.isActive
              ? data.sale.partner.id
              : null),
        partnerName: data.recipient.name,
        note: `領収書 ${data.receipt.number} の控え（発行した PDF）`,
      },
      { ...options, outgoing: data.receipt.standalone },
    );
    const saved = await saveIssuedPdf(db, "receipt", input.receiptId, options, register);
    if (data.invoice) await syncInvoicePage(db, data.invoice.id, readFile).catch(() => undefined);
    return saved;
  } catch {
    console.error("[niho-finance] the issued receipt PDF was not kept as a document");
    return null;
  }
}

export function readFile(key: string) {
  return getDocumentStorage().read(key);
}
