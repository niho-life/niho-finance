import type { CalendarDate, Money } from "@niho-finance/ledger";
import type { GenericCsvConfig, RowFailure } from "../types";
import { parseStatementAmount, parseStatementDate } from "./fields";
import { rowFailure } from "./rows";
import { isBlankRow } from "@niho-finance/ledger";

/** The cell at `index`, or `""` when the row is shorter. */
export function cellAt(row: readonly string[], index: number): string {
  return row[index] ?? "";
}

/** The date of a 汎用 row: one column, or 年・月・日 in three. `null` for a row that is no statement line. */
export function statementDateOf(
  row: readonly string[],
  columns: Pick<Partial<GenericCsvConfig["columns"]>, "date" | "month" | "day">,
): CalendarDate | null {
  if (columns.date === undefined) return null;
  const date = cellAt(row, columns.date);
  if (
    columns.month !== undefined &&
    columns.day !== undefined &&
    /^\d{2}$/.test(date.normalize("NFKC").trim())
  )
    return null;
  return parseStatementDate(
    columns.month === undefined || columns.day === undefined
      ? date
      : [date, cellAt(row, columns.month), cellAt(row, columns.day)].join("/"),
  );
}

export function statementEnd(
  table: string[][],
  start: number,
  dateColumns: readonly (number | null)[],
) {
  const total = (cell: string) => /^(合計|計|小計|総合計|総計)$/.test(headerKey(cell));
  let end = table.length;
  while (end > start) {
    const cells = table[end - 1]!;
    const hasDate = dateColumns.some(
      (column) => column !== null && cellAt(cells, column).trim() && !total(cellAt(cells, column)),
    );
    if (!isBlankRow(cells) && (hasDate || !cells.some(total))) break;
    end--;
  }
  return end;
}

/** A header cell compared without spaces and without full-width / half-width differences. */
export function headerKey(cell: string): string {
  return cell.normalize("NFKC").replace(/\s/gu, "");
}

/** Header rows are looked for in the first rows of the file only (12-imports §3.1). */
const HEADER_SEARCH_ROWS = 5;

/** Index of the first of the leading rows that `matches`, or `-1`. */
export function findHeaderRow(
  table: readonly (readonly string[])[],
  matches: (keys: string[]) => boolean,
  limit = HEADER_SEARCH_ROWS,
): number {
  return table.slice(0, limit).findIndex((row) => matches(row.map(headerKey)));
}

/** The failure of a file whose header row is not in its first rows (a format chosen by hand). */
export function missingHeaderFailures(
  table: readonly (readonly string[])[],
  header: readonly string[],
): RowFailure[] {
  const index = table.findIndex((row) => !isBlankRow(row));
  const first = table[index];
  return first
    ? [rowFailure(index + 1, `ヘッダ行（${header.join("、")}）が見つかりません`, first)]
    : [];
}

/** An amount cell: blank (no amount), unreadable, or a whole number of yen. */
export type AmountCell = { kind: "blank" } | { kind: "invalid" } | { kind: "amount"; value: Money };

export function readAmountCell(text: string): AmountCell {
  if (text.trim() === "") return { kind: "blank" };
  const value = parseStatementAmount(text);
  return value === null ? { kind: "invalid" } : { kind: "amount", value };
}
