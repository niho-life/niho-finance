import { percentageText } from "@niho-finance/reports";
import type { DealProfitList } from "@niho-finance/db";
import { withDisplayMinus } from "@/lib/format";
export function rate(gross: bigint, sales: bigint) {
  return withDisplayMinus(percentageText(gross, sales) ?? "—");
}
export function TaxLabel({ result }: { result: Pick<DealProfitList, "exempt" | "inclusive"> }) {
  return (
    <p className="text-sm text-muted">
      {result.exempt ? "税込（免税）" : "税抜"}
      {result.inclusive && "・損益計算書とは消費税の分だけ異なります"}
    </p>
  );
}
export function Meta({ items }: { items: (string | null | undefined)[] }) {
  return (
    <span className="flex flex-wrap gap-x-3 text-sm text-muted">
      {items.map((item, i) => item && <span key={i}>{item}</span>)}
    </span>
  );
}
