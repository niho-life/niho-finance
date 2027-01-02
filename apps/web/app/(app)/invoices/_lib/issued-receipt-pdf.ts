import { getDocumentFile, type Db, type ReceiptPdfData } from "@niho-finance/db";
import { renderReceiptPdf } from "@/lib/pdf/receipt";
import { getDocumentStorage, StoredFileNotFoundError } from "@niho-finance/storage";

export async function receiptPdfBytes(db: Db, data: ReceiptPdfData): Promise<Uint8Array> {
  if (data.receipt.pdfDocumentId && !data.receipt.voided) {
    const file = await getDocumentFile(db, data.receipt.pdfDocumentId);
    if (file) {
      try {
        return await getDocumentStorage().read(file.storageKey);
      } catch (error) {
        if (!(error instanceof StoredFileNotFoundError)) throw error;
        console.error("[niho-finance] the stored PDF of a receipt is missing", error);
      }
    }
  }
  return renderReceiptPdf(data);
}
