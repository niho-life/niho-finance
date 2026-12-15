export function receiptDetailHref(id: string, list: string): string {
  return list ? `/sales/receipts/${id}?list=${encodeURIComponent(list)}` : `/sales/receipts/${id}`;
}

export function receiptSourcePdfHref(invoiceId: string, id: string): string {
  return `/invoices/${invoiceId}/receipt/pdf?receipt=${encodeURIComponent(id)}`;
}
