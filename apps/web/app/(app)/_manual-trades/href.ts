import type { ManualOpenTradeDirection } from "@niho-finance/db";
export function manualTradeHref(direction: ManualOpenTradeDirection, id: string, listQuery = "") {
  const href = `/${direction === "receivable" ? "receivables" : "payables"}/manual/${id}`;
  return direction === "payable" && listQuery
    ? `${href}?list=${encodeURIComponent(listQuery)}`
    : href;
}
