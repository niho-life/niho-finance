export const CUSTOMER_DOCUMENT_TYPES = ["quote", "delivery", "invoice"] as const;
export const INVOICE_DOC_TYPES = [
  ...CUSTOMER_DOCUMENT_TYPES,
  "purchase_order",
  "payment_notice",
] as const;
export type InvoiceDocType = (typeof INVOICE_DOC_TYPES)[number];

/** 一度に確かめて送れる書類の数。 */
export const SALE_SEND_LIMIT = 50;

export function isSupplierDocument(
  type: InvoiceDocType,
): type is "purchase_order" | "payment_notice" {
  return type === "purchase_order" || type === "payment_notice";
}

/** 担当者名 on a customer document (18 §16). */
export const RECIPIENT_CONTACT_NAME_MAX = 100;

export const INVOICE_DOC_TYPE_LABELS: Readonly<Record<InvoiceDocType, string>> = {
  quote: "見積書",
  delivery: "納品書",
  invoice: "請求書",
  purchase_order: "発注書",
  payment_notice: "支払通知書",
};

export function isInvoiceDocType(value: unknown): value is InvoiceDocType {
  return typeof value === "string" && (INVOICE_DOC_TYPES as readonly string[]).includes(value);
}

export const INVOICE_STATUSES = ["draft", "issued", "sent", "paid", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const INVOICE_STATUS_LABELS: Readonly<Record<InvoiceStatus, string>> = {
  draft: "下書き",
  issued: "発行済み",
  sent: "送付済み",
  paid: "入金済み",
  void: "無効",
};

/** The prefix of a number per type (18 §2): `INV-2026-0001`. */
export function isDraftInvoiceNumber(number: string): boolean {
  return /^[A-Z]+-draft-/.test(number);
}

/** The number as owners see it: 「下書き」 for a draft's placeholder. */
export function invoiceNumberLabel(number: string): string {
  return isDraftInvoiceNumber(number) ? "下書き" : number;
}
