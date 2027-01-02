import { savePendingInvoicePdfs } from "@niho-finance/db";
import {
  keepInvoicePdfAsDocument,
  keepReceiptPdfAsDocument,
} from "@/app/(app)/invoices/_lib/evidence";
import { JOB_ACTOR, type JobContext } from "@/lib/jobs/run";

export async function invoicePdfsJob({ prisma }: JobContext) {
  const options = { actor: JOB_ACTOR };
  return savePendingInvoicePdfs(prisma, (kind, id) =>
    kind === "invoice"
      ? keepInvoicePdfAsDocument(prisma, id, options)
      : keepReceiptPdfAsDocument(prisma, { receiptId: id }, options),
  );
}
