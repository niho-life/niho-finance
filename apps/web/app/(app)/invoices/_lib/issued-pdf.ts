import { getDocumentFile, type Db, type InvoiceDetail } from "@niho-finance/db";
import { renderInvoicePdf, toInvoicePdfData } from "@/lib/pdf/invoice";
import { getDocumentStorage, StoredFileNotFoundError } from "@niho-finance/storage";

/** The same issued PDF in the preview route and the attachment (18 §11). */
export async function invoicePdfBytes(db: Db, detail: InvoiceDetail): Promise<Uint8Array> {
  if (detail.pdfDocumentId && detail.status !== "void") {
    const file = await getDocumentFile(db, detail.pdfDocumentId);
    if (file) {
      try {
        return await getDocumentStorage().read(file.storageKey);
      } catch (error) {
        if (!(error instanceof StoredFileNotFoundError)) throw error;
      }
    }
  }
  return renderInvoicePdf(toInvoicePdfData(detail));
}
