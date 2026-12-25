import type { RecordedEvidence } from "@niho-finance/db";
import { formatDate, formatYenDisplay } from "@/lib/format";

/** 「2026/11/05 · 摘要 · 1,650」: the transaction that 「取引と証憑を取り消す」 undoes. */
export function recordedEvidenceSummary(target: RecordedEvidence): string {
  return [formatDate(target.date), target.description, formatYenDisplay(target.amount)].join(" · ");
}
