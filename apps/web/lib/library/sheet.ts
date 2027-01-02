import type { LibrarySheet, SheetColumnType } from "@niho-finance/db/library-body";

/** What a sheet does, without a screen (40-library §9.6). Nothing here changes its argument. */

export type SheetColumn = LibrarySheet["columns"][number];
export type SheetRow = LibrarySheet["rows"][number];

export const MAX_ROWS = 2_000;
export const MAX_COLUMNS = 50;
export const MAX_CELL = 10_000;
export const NEW_WIDTH = 160;

export interface SheetLimits {
  rows: number;
  columns: number;
}
const LIMITS: SheetLimits = { rows: MAX_ROWS, columns: MAX_COLUMNS };

export const COLUMN_TYPES: readonly [SheetColumnType, string][] = [
  ["text", "文字"],
  ["number", "数"],
  ["date", "日付"],
  ["check", "チェック"],
  ["select", "選択肢"],
];

/** `splice` on a copy. */
function spliced<T>(list: readonly T[], at: number, remove: number, ...added: readonly T[]): T[] {
  return [...list.slice(0, at), ...added, ...list.slice(at + remove)];
}

export const newId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);

const CHECKED = new Set(["1", "true", "✓", "✔", "☑", "○", "〇", "はい", "済", "yes"]);
const UNCHECKED = new Set(["", "0", "false", "☐", "×", "いいえ", "no"]);

/** A number as the sheet keeps it: `¥1,200` and `△1,200` are what people paste. Null when it is not one. */
function numberOf(text: string): string | null {
  const plain = text.normalize("NFKC").replace(/[\s,¥円]/g, "");
  const match = /^([-+△▲−]?)(\d+)(\.\d+)?$/.exec(plain) ?? /^(\()(\d+)(\.\d+)?\)$/.exec(plain);
  if (!match) return null;
  const digits = `${(match[2] ?? "").replace(/^0+(?=\d)/, "")}${match[3] ?? ""}`;
  const minus = match[1] !== "" && match[1] !== "+" && /[1-9]/.test(digits);
  return `${minus ? "-" : ""}${digits}`;
}

/** A day as `2027-01-05`. A day without a year is of this year. Null when there is no such day. */
function dayOf(text: string, year = new Date().getFullYear()): string | null {
  const plain = text.normalize("NFKC").trim();
  const full =
    /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(plain) ??
    /^(\d{4})(\d{2})(\d{2})$/.exec(plain);
  const short = /^(\d{1,2})[/月](\d{1,2})日?$/.exec(plain);
  const [y, m, d] = full
    ? [Number(full[1]), Number(full[2]), Number(full[3])]
    : short
      ? [year, Number(short[1]), Number(short[2])]
      : [0, 0, 0];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (!y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

/** The value as its column keeps it. What does not fit the type stays as it was written. */
export function normalizeCell(type: SheetColumnType, text: string): string {
  const value = text.slice(0, MAX_CELL);
  if (type === "number") return numberOf(value) ?? value;
  if (type === "date") return dayOf(value) ?? value;
  if (type === "check") {
    const plain = value.normalize("NFKC").trim().toLowerCase();
    return CHECKED.has(plain) ? "1" : UNCHECKED.has(plain) ? "" : value;
  }
  return type === "select" ? value.trim() : value;
}

/** The value as people read it. */
export function displayCell(type: SheetColumnType, value: string): string {
  const kept = normalizeCell(type, value);
  if (type === "number" && numberOf(kept) === kept) {
    const [whole = "", part] = kept.split(".");
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return part === undefined ? grouped : `${grouped}.${part}`;
  }
  if (type === "date" && dayOf(kept) === kept) return kept.replaceAll("-", "/");
  return type === "check" && kept === "1" ? "✓" : kept;
}

/** True when the value is not of the type of its column. */
export function misfit(column: SheetColumn, value: string): boolean {
  if (!value) return false;
  const kept = normalizeCell(column.type, value);
  if (column.type === "number") return numberOf(kept) === null;
  if (column.type === "date") return dayOf(kept) === null;
  return column.type === "check" && kept !== "1" && kept !== "";
}

export interface CellEdit {
  row: string;
  column: string;
  value: string;
}

export function setCells(sheet: LibrarySheet, edits: readonly CellEdit[]): LibrarySheet {
  const types = new Map(sheet.columns.map((column) => [column.id, column.type]));
  const byRow = new Map<string, CellEdit[]>();
  for (const edit of edits) byRow.set(edit.row, [...(byRow.get(edit.row) ?? []), edit]);
  let changed = false;
  const rows = sheet.rows.map((row) => {
    let cells = row.cells;
    for (const { column, value } of byRow.get(row.id) ?? []) {
      const type = types.get(column);
      if (!type) continue;
      const next = normalizeCell(type, value);
      if ((cells[column] ?? "") === next) continue;
      if (cells === row.cells) cells = { ...cells };
      if (next) cells[column] = next;
      else delete cells[column];
    }
    if (cells === row.cells) return row;
    changed = true;
    return { ...row, cells };
  });
  return changed ? { ...sheet, rows } : sheet;
}

export function insertRows(
  sheet: LibrarySheet,
  at: number,
  count = 1,
  limits = LIMITS,
): LibrarySheet {
  const added = Array.from(
    { length: Math.max(0, Math.min(count, limits.rows - sheet.rows.length)) },
    (): SheetRow => ({ id: newId(), cells: {} }),
  );
  return added.length ? { ...sheet, rows: spliced(sheet.rows, at, 0, ...added) } : sheet;
}

export function removeRows(sheet: LibrarySheet, ids: ReadonlySet<string>): LibrarySheet {
  return { ...sheet, rows: sheet.rows.filter((row) => !ids.has(row.id)) };
}

/** Moves a block of rows by one place; `by` is -1 or 1. */
export function moveRows(sheet: LibrarySheet, ids: ReadonlySet<string>, by: -1 | 1): LibrarySheet {
  return { ...sheet, rows: moved(sheet.rows, ids, by) };
}

export function moveColumn(sheet: LibrarySheet, id: string, by: -1 | 1): LibrarySheet {
  return { ...sheet, columns: moved(sheet.columns, new Set([id]), by) };
}

function moved<T extends { id: string }>(list: readonly T[], ids: ReadonlySet<string>, by: -1 | 1) {
  const places = list.flatMap((item, index) => (ids.has(item.id) ? [index] : []));
  const first = places[0] ?? -1;
  const last = places.at(-1) ?? -1;
  const beside = by < 0 ? first - 1 : last + 1;
  const neighbour = list[beside];
  if (first < 0 || !neighbour) return [...list];
  return spliced(spliced(list, beside, 1), by < 0 ? last : first, 0, neighbour);
}

function freeName(columns: readonly SheetColumn[]) {
  const names = new Set(columns.map((column) => column.name));
  let number = columns.length + 1;
  while (names.has(`列 ${number}`)) number += 1;
  return `列 ${number}`;
}

export function insertColumn(sheet: LibrarySheet, at: number, limits = LIMITS): LibrarySheet {
  if (sheet.columns.length >= limits.columns) return sheet;
  const column: SheetColumn = {
    id: newId(),
    name: freeName(sheet.columns),
    type: "text",
    width: NEW_WIDTH,
  };
  return { ...sheet, columns: spliced(sheet.columns, at, 0, column) };
}

export function removeColumn(sheet: LibrarySheet, id: string): LibrarySheet {
  if (sheet.columns.length <= 1) return sheet;
  return {
    columns: sheet.columns.filter((column) => column.id !== id),
    rows: sheet.rows.map((row) => {
      if (!(id in row.cells)) return row;
      const cells = { ...row.cells };
      delete cells[id];
      return { ...row, cells };
    }),
  };
}

export function changeColumn(
  sheet: LibrarySheet,
  id: string,
  patch: Partial<Omit<SheetColumn, "id">>,
): LibrarySheet {
  return {
    ...sheet,
    columns: sheet.columns.map((column) => {
      if (column.id !== id) return column;
      const next = { ...column, ...patch };
      if (next.type !== "select") {
        const { options: _, ...rest } = next;
        return rest;
      }
      // The values already there are the first choices.
      next.options ??= [
        ...new Set(sheet.rows.map((row) => (row.cells[id] ?? "").trim()).filter(Boolean)),
      ].slice(0, 50);
      return next;
    }),
  };
}

export interface SheetSort {
  column: string;
  down: boolean;
}

/** Keeps the rows whose cell holds the text, or is one of the values. */
export type SheetFilter = { column: string } & ({ text: string } | { values: readonly string[] });

const plainText = (text: string) => text.normalize("NFKC").toLowerCase();

/** The rows one person sees: filtered and sorted, without touching the order of the sheet. */
export function viewRows(
  sheet: LibrarySheet,
  sort: SheetSort | null,
  filters: readonly SheetFilter[],
): SheetRow[] {
  const column = new Map(sheet.columns.map((item) => [item.id, item]));
  const live = filters.filter((filter) => column.has(filter.column));
  const rows = live.length
    ? sheet.rows.filter((row) =>
        live.every((filter) => {
          const type = column.get(filter.column)?.type ?? "text";
          const value = normalizeCell(type, row.cells[filter.column] ?? "");
          if ("values" in filter) return filter.values.includes(value);
          const wanted = plainText(filter.text);
          return (
            plainText(displayCell(type, value)).includes(wanted) ||
            plainText(value).includes(wanted)
          );
        }),
      )
    : sheet.rows;
  const by = sort && column.get(sort.column);
  if (!by) return rows;
  const order = sort.down ? -1 : 1;
  const text = new Intl.Collator("ja", { numeric: true });
  return rows
    .map((row) => ({ row, value: normalizeCell(by.type, row.cells[by.id] ?? "") }))
    .sort((a, b) => {
      // The empty ones are last in both directions.
      if (!a.value || !b.value) return Number(!a.value) - Number(!b.value);
      if (by.type === "number") {
        const [x, y] = [Number(a.value), Number(b.value)];
        if (Number.isNaN(x) || Number.isNaN(y))
          return Number(Number.isNaN(x)) - Number(Number.isNaN(y));
        return (x - y) * order;
      }
      return text.compare(a.value, b.value) * order;
    })
    .map(({ row }) => row);
}

/** Cells copied from Excel or Google Sheets: tabs between, quotes around what holds a line break. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let at = 0;
  const source = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  while (at <= source.length) {
    let value = "";
    if (source[at] === '"') {
      const quoted = /^"((?:[^"]|"")*)"(?=[\t\n]|$)/.exec(source.slice(at));
      if (quoted) {
        value = (quoted[1] ?? "").replaceAll('""', '"');
        at += quoted[0].length;
      }
    }
    while (at < source.length && source[at] !== "\t" && source[at] !== "\n") value += source[at++];
    rows.at(-1)?.push(value);
    if (at >= source.length) break;
    if (source[at] === "\n") rows.push([]);
    at += 1;
  }
  return rows;
}

const tsvCell = (value: string) =>
  /[\t\n"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

export function toTsv(rows: readonly SheetRow[], columns: readonly SheetColumn[]): string {
  return rows
    .map((row) =>
      columns
        .map((column) => {
          const value = row.cells[column.id] ?? "";
          // A check is a word in other tools; the rest goes as it is kept, so that it stays a number.
          return tsvCell(
            column.type === "check" && (value === "1" || !value)
              ? value
                ? "TRUE"
                : "FALSE"
              : value,
          );
        })
        .join("\t"),
    )
    .join("\n");
}

/**
 * Puts a block of values at a cell of the rows on the screen. New rows and columns are added at the
 * end when it does not fit, unless `limits` is null; `dropped` is what was left out.
 */
export function pasteCells(
  sheet: LibrarySheet,
  shown: readonly SheetRow[],
  at: { row: number; column: number },
  values: readonly (readonly string[])[],
  limits: SheetLimits | null = LIMITS,
  allowed: (edit: CellEdit) => boolean = () => true,
): { sheet: LibrarySheet; dropped: { rows: number; columns: number; cells: number } } {
  const wide = Math.max(0, ...values.map((row) => row.length));
  let next = sheet;
  if (limits) {
    next = insertRows(next, next.rows.length, at.row + values.length - shown.length, limits);
    while (next.columns.length < Math.min(limits.columns, at.column + wide))
      next = insertColumn(next, next.columns.length, limits);
  }
  const targets = [...shown, ...next.rows.slice(sheet.rows.length)];
  const edits = values.flatMap((cells, down) => {
    const row = targets[at.row + down];
    return cells.flatMap((value, right) => {
      const column = next.columns[at.column + right];
      return row && column ? [{ row: row.id, column: column.id, value }] : [];
    });
  });
  const kept = edits.filter(allowed);
  return {
    sheet: setCells(next, kept),
    dropped: {
      cells: edits.length - kept.length,
      rows: Math.max(0, at.row + values.length - targets.length),
      columns: Math.max(0, at.column + wide - next.columns.length),
    },
  };
}
