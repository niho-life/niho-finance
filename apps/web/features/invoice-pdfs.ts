import {
  processInvoicePageReceipts,
  savePendingInvoicePdfs,
  syncChangedInvoiceCardLinks,
  syncChangedInvoicePages,
} from "@niho-finance/db";
import {
  keepInvoicePdfAsDocument,
  keepReceiptPdfAsDocument,
} from "@/app/(app)/invoices/_lib/evidence";
import { getDocumentStorage } from "@niho-finance/storage";
import { JOB_ACTOR, type JobContext } from "@/lib/jobs/run";

export async function invoicePdfsJob({ prisma }: JobContext) {
  const options = { actor: JOB_ACTOR };
  const cardLinks = await syncChangedInvoiceCardLinks(prisma, options);
  const pdfs = await savePendingInvoicePdfs(prisma, (kind, id) =>
    kind === "invoice"
      ? keepInvoicePdfAsDocument(prisma, id, options)
      : keepReceiptPdfAsDocument(prisma, { receiptId: id }, options),
  );
  const requests = await processInvoicePageReceipts(prisma, {
    ...options,
    keep: (receiptId) => keepReceiptPdfAsDocument(prisma, { receiptId }, options),
  });
  const pages = await syncChangedInvoicePages(prisma, (key) => getDocumentStorage().read(key));
  return { ...pdfs, cardLinks, requests, pages };
}
