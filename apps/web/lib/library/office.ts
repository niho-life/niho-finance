import type { LibrarySheet } from "@niho-finance/db/library-body";
import type { ExcelSheet, OfficeEdit } from "@niho-finance/office/types";
import { MAX_CELL, type SheetColumn } from "./sheet";

/** The cells of a file as the sheet on the screen takes them (40-library §10). */

/** What a cell of a file looks like, and why it cannot be written. */
export interface CellLook {
  shown?: string;
  align?: "right" | "center";
  dim?: boolean;
  locked?: string;
}

/** A, B, … Z, AA: the names of the columns of a file. */
export function columnLetters(index: number): string {
  let text = "";
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26))
    text = String.fromCharCode(65 + ((rest - 1) % 26)) + text;
  return text;
}

const textColumn = (id: string, name: string, width: number): SheetColumn => ({
  id,
  name,
  type: "text",
  width,
});

/** Full-width letters take about two places. */
const placesOf = (text: string) =>
  [...text.split("\n", 1)[0]!.slice(0, 40)].reduce(
    (sum, letter) => sum + (letter > "\u{2e7f}" ? 2 : 1),
    0,
  );

/** The places that the numbers of each column take. */
function numberPlaces(sheet: ExcelSheet): number[] {
  const places: number[] = [];
  for (const row of Object.values(sheet.rowsWithCells))
    for (const [column, cell] of Object.entries(row))
      if (cell.align === "right")
        places[Number(column)] = Math.max(
          places[Number(column)] ?? 0,
          placesOf(cell.shown ?? cell.value),
        );
  return places;
}

/** The ids are the places in the file. Hidden columns are left out, and keep their letters. */
export function excelGrid(sheet: ExcelSheet): LibrarySheet {
  const numbers = numberPlaces(sheet);
  // The letters here are wider than in Excel, and a number that is cut reads as another number.
  const wide = (width: number, index: number) =>
    Math.min(400, Math.max(Math.round(width * 1.15) + 14, (numbers[index] ?? 0) * 9 + 24));
  return {
    columns: sheet.widths.flatMap((width, index) =>
      width ? [textColumn(String(index), columnLetters(index), wide(width, index))] : [],
    ),
    rows: Array.from({ length: sheet.rows }, (_, row) => ({
      id: String(row),
      cells: Object.fromEntries(
        Object.entries(sheet.rowsWithCells[row] ?? {}).flatMap(([column, { value }]) =>
          value ? [[column, value]] : [],
        ),
      ),
    })),
  };
}

/** A number, an amount or a date as it is written in a cell. */
const NUMERIC = /^[-+(]?[¥$]?[-+]?\d[\d,./-]*%?\)?$/;

export function excelLook(sheet: ExcelSheet) {
  return (row: string, column: string, value: string): CellLook | undefined => {
    const cell = sheet.rowsWithCells[Number(row)]?.[Number(column)];
    const untouched = value === (cell?.value ?? "");
    // What was written goes where Excel will put it.
    const align = untouched || cell?.align === "center" ? cell?.align : NUMERIC.test(value);
    return {
      ...(untouched && cell?.shown !== undefined ? { shown: cell.shown } : {}),
      ...(align ? { align: align === true ? "right" : align } : {}),
      ...(cell?.formula ? { dim: true, locked: "式のセルは Excel で直してください" } : {}),
      ...(cell && !cell.formula && (cell.locked || cell.value.length > MAX_CELL)
        ? { locked: "このセルは直せません" }
        : {}),
    };
  };
}

type ExcelEdit = Extract<OfficeEdit, { kind: "excel" }>["cells"];

/** The cells that were written. No row or column of an Excel file moves. */
export function excelCells(id: string, before: LibrarySheet, now: LibrarySheet): ExcelEdit {
  return now.rows.flatMap((row, index) => {
    const old = before.rows[index]?.cells ?? {};
    if (row.cells === old) return [];
    return [...new Set([...Object.keys(old), ...Object.keys(row.cells)])].flatMap((column) => {
      const value = row.cells[column] ?? "";
      return value === (old[column] ?? "")
        ? []
        : [{ sheet: id, row: Number(row.id), column: Number(column), value }];
    });
  });
}

export function csvGrid(rows: readonly (readonly string[])[]): LibrarySheet {
  const wide = rows.reduce((most, row) => Math.max(most, row.length), 1);
  const sample = rows.slice(0, 200);
  return {
    columns: Array.from({ length: wide }, (_, index) => {
      const places = sample.reduce((most, row) => Math.max(most, placesOf(row[index] ?? "")), 0);
      return textColumn(`col-${index}`, "", Math.max(80, Math.min(320, places * 8 + 24)));
    }),
    rows: rows.map((row, index) => ({
      id: `row-${index}`,
      cells: Object.fromEntries(
        row.flatMap((value, column) => (value ? [[`col-${column}`, value]] : [])),
      ),
    })),
  };
}

/** Preserve original cells that exceed the grid's editing limit. */
export function csvLook(sheet: LibrarySheet) {
  const rows = new Map(sheet.rows.map((row) => [row.id, row.cells]));
  return (row: string, column: string): CellLook | undefined =>
    (rows.get(row)?.[column]?.length ?? 0) > MAX_CELL
      ? { locked: "このセルは長すぎるため、ここでは直せません" }
      : undefined;
}

/** The place in the file; null for a row or a column that was added. */
const placeOf = (id: string) => (id.includes("-") ? Number(id.slice(4)) : null);

export function csvEdit(before: LibrarySheet, now: LibrarySheet): OfficeEdit {
  const old = new Map(before.rows.map((row) => [row.id, row]));
  const added = now.columns.some((column) => placeOf(column.id) === null);
  // Enter on the last row adds one: a row that was left empty at the end is not written.
  const blank = (row: LibrarySheet["rows"][number]) =>
    placeOf(row.id) === null && !Object.values(row.cells).some(Boolean);
  let end = now.rows.length;
  while (end && blank(now.rows[end - 1]!)) end--;
  return {
    kind: "csv",
    columns: now.columns.map((column) => placeOf(column.id)),
    rows: now.rows.slice(0, end).map((row) => ({
      from: placeOf(row.id),
      // A row nobody touched is not sent again.
      cells:
        !added && old.get(row.id) === row
          ? null
          : now.columns.map((column) => row.cells[column.id] ?? ""),
    })),
  };
}
