import type { DealProfitDetail } from "@niho-finance/db";
export function referenceOnly(row: DealProfitDetail["rows"][number]) {
  return (
    row.kind === "recurring" ||
    ["発注書", "見積書", "納品書"].includes(row.label) ||
    ["下書き", "承認待ち"].includes(row.status)
  );
}

export function recordSections(rows: DealProfitDetail["rows"]) {
  const sections: Record<
    "見積書" | "納品書" | "売上" | "発注" | "仕入・経費",
    DealProfitDetail["rows"]
  > = {
    見積書: [],
    納品書: [],
    売上: [],
    発注: [],
    "仕入・経費": [],
  };
  for (const row of rows) {
    if (row.label === "見積書" || row.label === "納品書") sections[row.label].push(row);
    else if (row.label === "発注書") sections.発注.push(row);
    else if (row.kind === "journal") {
      if (!row.purchase || row.mixed) sections.売上.push(row);
      if (row.purchase || row.mixed) sections["仕入・経費"].push(row);
    } else sections.売上.push(row);
  }
  return sections;
}
