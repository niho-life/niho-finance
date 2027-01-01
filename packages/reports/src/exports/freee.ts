/**
 * freee の仕訳インポート形式 (14-reports §11.1): the template with separate debit and credit
 * columns, `[表題行]` / `[明細行]` in the first column, one 伝票番号 per entry.
 */
import type { CalendarDate } from "@niho-finance/ledger";
import { slashDate } from "../format";
import { indexSource, type ReportLine, type ReportSource, type SourceIndex } from "../source";
import { exportBookOnlyNotes, exportDescription, pairLines } from "./pairing";
import { freeeTaxName, isTransitionalPurchase } from "./tax-names";
import { EXPORT_WARNING_HEADER, exportWarningRow } from "./warnings";

export const FREEE_HEADER = [
  "[表題行]",
  "日付",
  "伝票番号",
  "決算整理仕訳",
  "借方勘定科目",
  "借方科目コード",
  "借方補助科目",
  "借方取引先",
  "借方取引先コード",
  "借方部門",
  "借方品目",
  "借方メモタグ",
  "借方セグメント1",
  "借方セグメント2",
  "借方セグメント3",
  "借方金額",
  "借方税区分",
  "借方税額",
  "貸方勘定科目",
  "貸方科目コード",
  "貸方補助科目",
  "貸方取引先",
  "貸方取引先コード",
  "貸方部門",
  "貸方品目",
  "貸方メモタグ",
  "貸方セグメント1",
  "貸方セグメント2",
  "貸方セグメント3",
  "貸方金額",
  "貸方税区分",
  "貸方税額",
  "摘要",
] as const;

export interface JournalExportRange {
  from: CalendarDate;
  to: CalendarDate;
}

function sideCells(
  line: ReportLine | null,
  index: SourceIndex,
  taxes: ReadonlyMap<ReportLine, readonly [name: string, amount: string]>,
): string[] {
  if (!line) return Array.from({ length: 14 }, () => "");
  const account = index.accountsById.get(line.accountId);
  if (!account) throw new Error(`reports: account ${line.accountId} is not in the source`);
  const sub = line.subAccountId ? index.subAccountsById.get(line.subAccountId) : undefined;
  const partner = line.partnerId ? index.partnersById.get(line.partnerId) : undefined;
  const segment = line.segmentId ? index.segmentsById.get(line.segmentId) : undefined;
  const tags = line.memoTagIds
    .map((id) => index.memoTagsById.get(id)?.name)
    .filter((name): name is string => typeof name === "string");
  return [
    account.name,
    account.code,
    sub?.name ?? "",
    partner?.name ?? "",
    "",
    "",
    "",
    tags.join("|"),
    segment?.name ?? "",
    "",
    "",
    line.amount.toString(),
    ...taxes.get(line)!,
  ];
}

/** Both sets of CSV rows include their headers. Omit whole vouchers to preserve their balance. */
export function buildFreeeJournalExport(
  source: ReportSource,
  range: JournalExportRange,
  selected?: ReadonlySet<string>,
): { rows: string[][]; warnings: string[][]; excludedIds: string[] } {
  const index = indexSource(source);
  const rows: string[][] = [[...FREEE_HEADER]];
  const excludedIds: string[] = [];
  const warnings: string[][] = [[...EXPORT_WARNING_HEADER]];
  for (const entry of index.entries) {
    if (selected && !selected.has(entry.id)) continue;
    if (entry.entryDate < range.from || entry.entryDate > range.to) continue;
    // A reversal carries the original transaction's tax amounts and treatment.
    const taxDate =
      (entry.reversalOfId && index.entriesById.get(entry.reversalOfId)?.entryDate) ||
      entry.entryDate;
    const taxes = new Map<ReportLine, readonly [name: string, amount: string]>();
    for (const line of entry.lines) {
      const { name, deductiblePercent } = freeeTaxName(line.taxCategoryCode, taxDate);
      if (name !== undefined) {
        // freee keeps the creditable share as the tax of a purchase under 経過措置.
        const tax = (line.taxAmount * BigInt(deductiblePercent ?? 100)) / 100n;
        taxes.set(line, [name, tax.toString()]);
      } else {
        const transitional = isTransitionalPurchase(line.taxCategoryCode);
        warnings.push(
          exportWarningRow(
            index,
            entry,
            line,
            transitional ? deductiblePercent : null,
            !transitional
              ? "この税率に当たる freee の税区分を確認できていません"
              : deductiblePercent === null
                ? "取引日に適用できる経過措置がありません"
                : "この税率と控除割合に当たる freee の税区分を確認できていません",
          ),
        );
      }
    }
    if (taxes.size !== entry.lines.length) {
      excludedIds.push(entry.id);
      continue;
    }
    const adjusting = entry.kind === "adjusting" || entry.kind === "closing" ? "1" : "";
    for (const row of pairLines(entry)) {
      rows.push([
        "[明細行]",
        slashDate(entry.entryDate),
        String(entry.no),
        adjusting,
        ...sideCells(row.debit, index, taxes),
        ...sideCells(row.credit, index, taxes),
        [exportDescription(entry), ...exportBookOnlyNotes(row)].filter(Boolean).join(" "),
      ]);
    }
  }
  return { rows, warnings, excludedIds };
}
