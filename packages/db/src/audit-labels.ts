import {
  INVOICE_DOC_TYPE_LABELS,
  isDraftInvoiceNumber,
  formatYen,
  type Money,
  type InvoiceDocType,
} from "@niho-finance/ledger";
/** For the audit log screen: what an `entity = payable` row names (「支払 <取引先> <内容>」). */
export function payableAuditName(row: {
  partnerName: string | null;
  note: string | null;
  originalName: string | null;
}): string {
  return [row.partnerName ?? "", documentTitle(row)].filter((part) => part !== "").join(" ");
}

export function documentTitle(row: { note: string | null; originalName: string | null }): string {
  return row.note?.trim() || row.originalName || "請求書";
}
export function formatStatementAmount(amount: Money): string {
  return amount < 0n ? `−${formatYen(-amount)}` : formatYen(amount);
}
export function invoiceAuditName(row: { docType: InvoiceDocType; number: string }): string {
  return isDraftInvoiceNumber(row.number)
    ? `${INVOICE_DOC_TYPE_LABELS[row.docType]}（下書き）`
    : row.number;
}

export function customerImportName(fileName: string | null) {
  return fileName ?? "貼り付けた表";
}
