import type { Db } from "./audit";
import { getCompanyFeatures } from "./company-features";
import { lockInvoice, attachInvoicePdf } from "./invoices";
import { lockReceipt, attachReceiptPdf } from "./receipts";
import { runInTransaction, type Tx } from "./transaction";

type Kind = "invoice" | "receipt";

/** Rendering is outside the lock. Only the winner stores the file and registers the evidence. */
export async function saveIssuedPdf(
  db: Db,
  kind: Kind,
  id: string,
  options: { actor: string },
  save: (tx: Tx) => Promise<{ documentId: string }>,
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
    const saved = await save(tx);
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
  const [invoices, receipts] = await Promise.all([
    db.invoice.findMany({
      where: { pdfDocumentId: null, status: { in: ["issued", "sent", "paid"] } },
      select: { id: true },
      orderBy: { issuedAt: "asc" },
      take: 20,
    }),
    db.receipt.findMany({
      where: { pdfDocumentId: null, voidedAt: null },
      select: { id: true },
      orderBy: { issuedAt: "asc" },
      take: 20,
    }),
  ]);
  let saved = 0,
    failed = 0;
  for (const [kind, rows] of [
    ["invoice", invoices],
    ["receipt", receipts],
  ] as const) {
    for (const { id } of rows) {
      if (await keep(kind, id)) saved++;
      else failed++;
    }
  }
  return { ok: failed === 0, saved, failed };
}
