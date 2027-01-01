import { slashDate } from "../format";
import type { ReportEntry, ReportLine, SourceIndex } from "../source";

/** The lines for which an import file has no tax category name: their vouchers are left out of it. */
export const EXPORT_WARNING_HEADER = [
  "仕訳番号",
  "日付",
  "行",
  "貸借",
  "勘定科目",
  "控除割合",
  "理由",
] as const;

export function exportWarningRow(
  index: SourceIndex,
  entry: ReportEntry,
  line: ReportLine,
  deductiblePercent: number | null,
  reason: string,
): string[] {
  return [
    String(entry.no),
    slashDate(entry.entryDate),
    String(line.lineNo),
    line.side === "debit" ? "借方" : "貸方",
    index.accountsById.get(line.accountId)?.name ?? "",
    deductiblePercent === null ? "" : `${deductiblePercent}%`,
    reason,
  ];
}
