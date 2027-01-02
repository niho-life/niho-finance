import type { DealProfitDetail } from "@niho-finance/db";
export function referenceOnly(row: DealProfitDetail["rows"][number]) {
  return (
    row.kind === "recurring" ||
    ["発注書", "見積書", "納品書"].includes(row.label) ||
    ["下書き", "承認待ち"].includes(row.status)
  );
}
