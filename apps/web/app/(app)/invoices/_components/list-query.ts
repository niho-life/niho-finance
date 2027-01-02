import { salesListHref } from "@/lib/sales-query";
import {
  INVOICE_DOC_TYPE_LABELS,
  invoiceNumberLabel,
  isDraftInvoiceNumber,
  type InvoiceDocType,
} from "@niho-finance/ledger";

const LIST_KEYS = new Set([
  "queue",
  "type",
  "period",
  "status",
  "partner",
  "q",
  "page",
  "tab",
  "target",
  "view",
]);

/**
 * The list a detail was opened from (`?list=` carries its query), so that 戻る keeps the filters
 * (18 §9.1). Only the list's own parameters are kept.
 */
export function listHref(list: unknown): string {
  return salesListHref(listContext(list));
}

export function listContext(list: unknown): string {
  if (typeof list !== "string" || list.length > 1_000) return "";
  const kept = new URLSearchParams();
  for (const [key, value] of new URLSearchParams(list)) {
    if (LIST_KEYS.has(key) && value.length <= 100) kept.set(key, value);
  }
  return kept.toString();
}

export function detailHref(id: string, listQuery: string): string {
  return listQuery ? `/invoices/${id}?list=${encodeURIComponent(listQuery)}` : `/invoices/${id}`;
}

export function editInvoiceHref(id: string, listQuery: string, fromList = false): string {
  const path = `/invoices/${id}/edit`;
  if (!listQuery) return path;
  const params = new URLSearchParams({ list: listQuery });
  if (fromList) params.set("from", "list");
  return `${path}?${params}`;
}

export function newInvoiceHref(options: {
  type?: InvoiceDocType | "advance";
  from?: string;
  copy?: string;
  list?: string;
}): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(options)) if (value) query.set(name, value);
  return query.size ? `/invoices/new?${query}` : "/invoices/new";
}

/** 「請求書 INV-2026-0001」, or 「請求書（下書き）」 before the issue: never the placeholder number. */
export function documentName(document: {
  docType: InvoiceDocType;
  number: string;
  advance?: boolean;
}): string {
  const type = document.advance ? "請求書（前受金）" : INVOICE_DOC_TYPE_LABELS[document.docType];
  return isDraftInvoiceNumber(document.number)
    ? `${type}（下書き）`
    : `${type} ${invoiceNumberLabel(document.number)}`;
}
