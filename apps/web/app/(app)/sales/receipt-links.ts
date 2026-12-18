export function receiptDetailHref(id: string, list: string): string {
  return list ? `/sales/receipts/${id}?list=${encodeURIComponent(list)}` : `/sales/receipts/${id}`;
}

export function receiptPdfHref(id: string, download = false): string {
  return `/sales/receipts/${id}/pdf${download ? "?download=1" : ""}`;
}

export function newSaleReceiptHref(entry: string, list = ""): string {
  const query = new URLSearchParams({ entry });
  if (list) query.set("list", list);
  return `/sales/receipts/new?${query}`;
}

export function newStandaloneReceiptHref(list = ""): string {
  return list ? `/sales/receipts/new?list=${encodeURIComponent(list)}` : "/sales/receipts/new";
}
