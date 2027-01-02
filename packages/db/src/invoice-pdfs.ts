import type { Db } from "./audit";
import { getCompanyFeatures } from "./company-features";
import { lockInvoice, attachInvoicePdf } from "./invoices";
import { lockReceipt, attachReceiptPdf } from "./receipts";
import { runInTransaction, type Tx } from "./transaction";

type Kind = "invoice" | "receipt";

/** The file is already written. Only the winner registers and links it under the row lock. */
export async function saveIssuedPdf(
  db: Db,
  kind: Kind,
  id: string,
  options: { actor: string },
  register: (tx: Tx) => Promise<{ documentId: string }>,
) {
  return runInTransaction(db, async (tx) => {
    if (kind === "invoice") {
      const row = await lockInvoice(tx, id);
      if (row.status === "void" || row.status === "draft") return null;
      if (row.pdfDocumentId) return row.pdfDocumentId;
    } else {
      const { row } = await lockReceipt(tx, id);
      if (row.voidedAt) return null;
      if (row.pdfDocumentId) return row.pdfDocumentId;
    }
    const saved = await register(tx);
    if (kind === "invoice") await attachInvoicePdf(tx, id, saved, options);
    else await attachReceiptPdf(tx, id, saved, options);
    return saved.documentId;
  });
}

export async function savePendingInvoicePdfs(
  db: Db,
  keep: (kind: Kind, id: string) => Promise<string | null>,
) {
  if (!(await getCompanyFeatures(db)).invoicing) return { skipped: true };
  const cutoff = new Date(Date.now() - 120_000);
  const pending = await db.$queryRaw<{ kind: Kind; id: string }[]>`
    SELECT kind, id FROM (
      SELECT 'invoice' AS kind, id FROM invoice
      WHERE pdf_document_id IS NULL AND status IN ('issued', 'sent', 'paid') AND issued_at <= ${cutoff}
      UNION ALL
      SELECT 'receipt' AS kind, id FROM receipt
      WHERE pdf_document_id IS NULL AND voided_at IS NULL AND issued_at <= ${cutoff}
    ) pending
    ORDER BY random() LIMIT 20
  `;
  let saved = 0,
    failed = 0;
  for (const { kind, id } of pending) {
    if (await keep(kind, id)) saved++;
    else failed++;
  }
  return { ok: failed === 0, saved, failed };
}
