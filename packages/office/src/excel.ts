import { isDeepStrictEqual } from "node:util";
import { checkSize, clean, invalid, OfficeError } from "./errors";
import { builtin, formatNumber, numericInput } from "./format";
import {
  attr,
  child,
  children,
  escape,
  opening,
  part,
  prefix,
  raw,
  relations,
  replace,
  R,
  save,
  setAttr,
  wrap,
  X,
  type Xml,
} from "./xml";
import type { ExcelCell, ExcelSheet, OfficeEdit } from "./types";

const get = (node: Xml | undefined, name: string) => child(node, name, X);
const all = (node: Xml | undefined, name: string) => children(node, name, X);
const flag = (node: Xml | undefined, name: string) =>
  ["1", "true"].includes(attr(node, name) ?? "");
const blocked = () => {
  throw new OfficeError("このセルは直せません");
};
function position(ref: string) {
  const match = ref.match(/^\$?([A-Za-z]{1,3})\$?([1-9]\d*)$/) ?? invalid();
  let column = 0;
  for (const ch of match[1]!.toUpperCase()) column = column * 26 + ch.charCodeAt(0) - 64;
  return { row: Number(match[2]) - 1, column: column - 1 };
}
export function reference(row: number, column: number) {
  let name = "";
  for (let n = column + 1; n; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name + (row + 1);
}
function range(ref: string) {
  const [first, last = first] = ref.split(":");
  const a = position(first!),
    b = position(last!);
  if (a.row > b.row || a.column > b.column) invalid();
  return { a, b };
}
function stringValue(node: Xml | undefined) {
  const value =
    (get(node, "t")?.text ?? "") +
    all(node, "r")
      .map((run) => get(run, "t")?.text ?? "")
      .join("");
  return value.replace(/_x([a-f0-9]{4})_/gi, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
}
function styles(root: Xml | undefined) {
  const codes = new Map(
    all(get(root, "numFmts"), "numFmt").map((n) => [attr(n, "numFmtId"), attr(n, "formatCode")]),
  );
  return all(get(root, "cellXfs"), "xf").map((xf) => {
    const id = attr(xf, "numFmtId") ?? "0";
    const align: string | undefined = attr(get(xf, "alignment"), "horizontal");
    return {
      code: codes.get(id) ?? builtin(Number(id)),
      align: align === "center" || align === "right" ? align : undefined,
    } as const;
  });
}
type Style = ReturnType<typeof styles>[number];
function value(cell: Xml, strings: string[], style: Style | undefined, base: boolean): ExcelCell {
  const type = attr(cell, "t"),
    v = get(cell, "v")?.text ?? "";
  const align = style?.align;
  if (type === "inlineStr") return { value: stringValue(get(cell, "is")), ...(align && { align }) };
  if (!v) return { value: "", ...(align && { align }) };
  if (type === "s") return { value: strings[Number(v)] ?? invalid(), ...(align && { align }) };
  if (type === "b") return { value: v === "1" ? "TRUE" : "FALSE", ...(align && { align }) };
  if (type === "str" || type === "e") return { value: v, ...(align && { align }) };
  if (type === "d") return { value: v.replace("T", " "), align: "right" };
  const number = Number(v);
  if (!Number.isFinite(number)) invalid();
  return formatNumber(number, style?.code ?? "General", base);
}
type Row = { node: Xml; cells: Map<number, Xml> };
function readSheet(
  files: Map<string, Uint8Array>,
  path: string,
  meta: Xml,
  strings: string[],
  formats: Style[],
  base: boolean,
  budget: { count: number },
) {
  const root = part(files, path, X, "worksheet"),
    data = get(root, "sheetData") ?? invalid();
  const sheet: ExcelSheet = {
    id: attr(meta, "sheetId") ?? invalid(),
    name: attr(meta, "name") ?? "",
    locked: !!get(root, "sheetProtection"),
    widths: [],
    rows: 0,
    rowsWithCells: {},
  };
  const rows = new Map<number, Row>();
  const cols = all(get(root, "cols"), "col");
  const columns: Xml[] = [];
  for (const col of cols) {
    const min = Number(attr(col, "min")),
      max = Number(attr(col, "max"));
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min) invalid();
    for (let i = min - 1; i < Math.min(max, 305); i++) columns[i] = col;
  }
  const columnAt = (index: number) => columns[index];
  const styleAt = (row: number, col: number) =>
    attr(rows.get(row)?.cells.get(col), "s") ??
    attr(rows.get(row)?.node, "s") ??
    attr(columnAt(col), "style");
  let maxRow = 0,
    maxCol = 0,
    formulas = false;
  function put(row: number, col: number, cell: ExcelCell) {
    const line = (sheet.rowsWithCells[row] ??= {});
    if (!line[col]) checkSize(row + 1, col + 1, ++budget.count);
    line[col] = cell;
    maxRow = Math.max(maxRow, row + 1);
    maxCol = Math.max(maxCol, col + 1);
  }
  const arrays: string[] = [];
  const protectedRanges = new Set<string>();
  let rowNumber = 0;
  for (const node of all(data, "row")) {
    const row = Number(attr(node, "r") ?? rowNumber + 1) - 1;
    if (!Number.isInteger(row) || row < rowNumber) invalid();
    rowNumber = row + 1;
    const cells = new Map<number, Xml>();
    rows.set(row, { node, cells });
    let colNumber = 0;
    for (const cell of all(node, "c")) {
      const ref = attr(cell, "r");
      const pos = ref ? position(ref) : { row, column: colNumber };
      const col = pos.column;
      if (pos.row !== row || col < colNumber) invalid();
      colNumber = col + 1;
      cells.set(col, cell);
      const formula = get(cell, "f");
      if (!formula && !get(cell, "is") && !get(cell, "v")?.text) continue;
      const item = value(cell, strings, formats[Number(styleAt(row, col) ?? 0)], base);
      if (formula) {
        formulas = true;
        item.formula = true;
        // A file that Excel has not calculated yet: the formula is shown, not an empty cell.
        if (!get(cell, "v")?.text && attr(cell, "t") !== "str")
          item.shown = "=" + (formula.text || "…");
        if (attr(formula, "t") === "array") arrays.push(attr(formula, "ref") ?? invalid());
      }
      put(row, col, item);
    }
  }
  function protect(ref: string, kind: "formula" | "locked", skipFirst = false) {
    if (protectedRanges.has(kind + ref)) return;
    protectedRanges.add(kind + ref);
    const { a, b } = range(ref);
    checkSize(b.row + 1, b.column + 1, 0);
    for (let row = a.row; row <= b.row; row++)
      for (let col = a.column; col <= b.column; col++) {
        if (skipFirst && row === a.row && col === a.column) continue;
        const item = sheet.rowsWithCells[row]?.[col] ?? { value: "" };
        item[kind] = true;
        put(row, col, item);
      }
  }
  for (const ref of arrays) protect(ref, "formula");
  for (const merge of all(get(root, "mergeCells"), "mergeCell"))
    protect(attr(merge, "ref") ?? invalid(), "locked", true);
  const rel = relations(files, path);
  const related = (node: Xml, type: string) =>
    part(files, rel(type, attr(node, "id", R) ?? invalid()) ?? invalid(), X, type);
  for (const item of all(get(root, "tableParts"), "tablePart")) {
    const table = related(item, "table");
    const { a, b } = range(attr(table, "ref") ?? invalid());
    if (attr(table, "headerRowCount") !== "0")
      protect(reference(a.row, a.column) + ":" + reference(a.row, b.column), "locked");
    if (Number(attr(table, "totalsRowCount")) > 0 || flag(table, "totalsRowShown"))
      protect(reference(b.row, a.column) + ":" + reference(b.row, b.column), "locked");
  }
  for (const file of rel.all("pivotTableDefinition")) {
    const pivot = part(files, file, X, "pivotTableDefinition");
    protect(attr(get(pivot, "location"), "ref") ?? invalid(), "locked");
  }
  sheet.rows = maxRow + 30;
  const defaultWidth = attr(get(root, "sheetFormatPr"), "defaultColWidth");
  for (let i = 0; i < maxCol + 5; i++) {
    const column = columnAt(i);
    const width = attr(column, "width") ?? defaultWidth;
    sheet.widths.push(
      flag(column, "hidden")
        ? 0
        : width
          ? Math.min(400, Math.max(40, Math.round(Number(width) * 7 + 5)))
          : 64,
    );
  }
  return { sheet, root, path, data, rows, styleAt, formulas };
}
type Sheet = ReturnType<typeof readSheet>;
export function readExcel(files: Map<string, Uint8Array>) {
  const path = relations(files)("officeDocument") ?? invalid();
  const book = part(files, path, X, "workbook"),
    rel = relations(files, path);
  const base = flag(get(book, "workbookPr"), "date1904");
  const optional = (name: string) => {
    const file = rel(name);
    return file ? part(files, file, X, name === "sharedStrings" ? "sst" : "styleSheet") : undefined;
  };
  const strings = all(optional("sharedStrings"), "si").map(stringValue);
  const formats = styles(optional("styles"));
  const sheets = new Map<string, Sheet>();
  const budget = { count: 0 };
  let anyFormula = false;
  for (const meta of all(get(book, "sheets"), "sheet")) {
    const id = attr(meta, "id", R) ?? invalid(),
      file = rel("worksheet", id);
    if (!file) continue;
    if (["hidden", "veryHidden"].includes(attr(meta, "state") ?? "")) {
      const hidden = part(files, file, X, "worksheet");
      if (
        all(get(hidden, "sheetData"), "row").some((row) => all(row, "c").some((c) => get(c, "f")))
      )
        anyFormula = true;
      continue;
    }
    const entry = readSheet(files, file, meta, strings, formats, base, budget);
    if (sheets.has(entry.sheet.id)) invalid();
    sheets.set(entry.sheet.id, entry);
  }
  const visible = [...sheets.values()];
  const formulas = visible.some((entry) => entry.formulas);
  const body = {
    kind: "excel" as const,
    sheets: visible.map((entry) => entry.sheet),
    formulas,
    recalculates: flag(get(book, "calcPr"), "fullCalcOnLoad"),
  };
  return { book, path, body, sheets, formats, base, anyFormula: anyFormula || formulas };
}
export function writeCell(
  old: Xml | undefined,
  ref: string,
  style: string | undefined,
  input: string,
  code: string,
  base: boolean,
  p: string,
) {
  const value = clean(input);
  let head = old ? opening(old) : "<" + p + 'c r="' + ref + '">';
  if (!old && style !== undefined) head = setAttr(head, "s", style);
  const bool = attr(old, "t") === "b" && /^(true|false)$/i.test(value);
  const number = bool
    ? value.toUpperCase() === "TRUE"
      ? "1"
      : "0"
    : numericInput(value, code, base);
  const type = !value ? undefined : bool ? "b" : number === undefined ? "inlineStr" : undefined;
  head = setAttr(head, "t", type);
  if (value.length > 32767) throw new OfficeError("セルの文字は32,767字までです");
  const contents = !value
    ? ""
    : number !== undefined
      ? "<" + p + "v>" + number + "</" + p + "v>"
      : "<" +
        p +
        "is><" +
        p +
        't xml:space="preserve">' +
        escape(value.replace(/_x[0-9a-f]{4}_/gi, (m) => "_x005F_" + m.slice(1))) +
        "</" +
        p +
        "t></" +
        p +
        "is>";
  const extra =
    old?.children
      .filter((n) => !["is", "v"].includes(n.tag.local))
      .map(raw)
      .join("") ?? "";
  return head + contents + extra + "</" + (old?.tag.name ?? p + "c") + ">";
}
function ordered(items: Map<number, string>) {
  return [...items]
    .sort(([a], [b]) => a - b)
    .map(([, xml]) => xml)
    .join("");
}
function insert(root: Xml, xml: string, before: string[]) {
  const next = root.children.find((n) => n.tag.uri === X && before.includes(n.tag.local));
  return next
    ? replace(root, new Map([[next, xml + raw(next)]]))
    : replace(root, new Map(), undefined, xml);
}
function writeSheet(
  entry: Sheet,
  edits: Map<number, Map<number, string>>,
  formats: Style[],
  base: boolean,
) {
  const { root, data, rows, styleAt } = entry;
  const p = prefix(root),
    lines = new Map<number, string>();
  let firstRow = Infinity,
    lastRow = 0,
    firstCol = Infinity,
    lastCol = 0;
  for (const row of new Set([...rows.keys(), ...edits.keys()])) {
    const old = rows.get(row),
      change = edits.get(row);
    const cells = new Map<number, string>();
    for (const [col, node] of old?.cells ?? []) cells.set(col, raw(node));
    for (const [col, input] of change ?? []) {
      const style = styleAt(row, col);
      cells.set(
        col,
        writeCell(
          old?.cells.get(col),
          reference(row, col),
          style,
          input,
          formats[Number(style ?? 0)]?.code ?? "General",
          base,
          p,
        ),
      );
    }
    let left = Infinity,
      right = 0;
    for (const col of cells.keys()) {
      left = Math.min(left, col);
      right = Math.max(right, col);
    }
    if (cells.size) {
      firstRow = Math.min(firstRow, row);
      lastRow = Math.max(lastRow, row);
      firstCol = Math.min(firstCol, left);
      lastCol = Math.max(lastCol, right);
    }
    if (!change && old) {
      lines.set(row, raw(old.node));
      continue;
    }
    const head = old ? opening(old.node) : "<" + p + 'row r="' + (row + 1) + '">';
    const extra =
      old?.node.children
        .filter((n) => n.tag.local !== "c")
        .map(raw)
        .join("") ?? "";
    lines.set(
      row,
      setAttr(head, "spans", left + 1 + ":" + (right + 1)) +
        ordered(cells) +
        extra +
        "</" +
        (old?.node.tag.name ?? p + "row") +
        ">",
    );
  }
  const start = reference(firstRow, firstCol),
    end = reference(lastRow, lastCol);
  const ref = start === end ? start : start + ":" + end;
  const dimension = get(root, "dimension");
  const rowKeys = [...rows.keys()];
  const body =
    lines.size === rows.size
      ? replace(data, new Map(rowKeys.map((row) => [rows.get(row)!.node, lines.get(row)!])))
      : wrap(data, ordered(lines));
  const changes = new Map([[data, body]]);
  if (dimension) changes.set(dimension, setAttr(raw(dimension), "ref", ref));
  else {
    const before = root.children.find((n) => n.tag.local !== "sheetPr") ?? data;
    changes.set(
      before,
      "<" + p + 'dimension ref="' + ref + '"/>' + (changes.get(before) ?? raw(before)),
    );
  }
  return replace(root, changes);
}
export function writeExcel(
  files: Map<string, Uint8Array>,
  edit: Extract<OfficeEdit, { kind: "excel" }>,
  original: ReturnType<typeof readExcel>,
) {
  const { book, path, sheets, formats, base, anyFormula } = original;
  const changes = new Map<Sheet, Map<number, Map<number, string>>>();
  for (const { sheet, row, column, value } of edit.cells) {
    const entry = sheets.get(sheet) ?? blocked();
    const cell = entry.sheet.rowsWithCells[row]?.[column];
    if (
      !Number.isInteger(row) ||
      !Number.isInteger(column) ||
      row < 0 ||
      column < 0 ||
      row >= entry.sheet.rows ||
      column >= entry.sheet.widths.length ||
      entry.sheet.locked ||
      cell?.formula ||
      cell?.locked
    )
      blocked();
    const rows = changes.get(entry) ?? new Map<number, Map<number, string>>();
    const cells = rows.get(row) ?? new Map<number, string>();
    cells.set(column, value);
    rows.set(row, cells);
    changes.set(entry, rows);
  }
  let changed = false;
  for (const [entry, rows] of changes) {
    for (const [row, cells] of rows) {
      for (const [col, input] of cells)
        if ((entry.sheet.rowsWithCells[row]?.[col]?.value ?? "") === input) cells.delete(col);
      if (!cells.size) rows.delete(row);
    }
    if (!rows.size) continue;
    changed = true;
    save(files, entry.path, entry.root, writeSheet(entry, rows, formats, base));
  }
  if (!changed) return false;
  if (anyFormula && !flag(get(book, "calcPr"), "fullCalcOnLoad")) {
    const calc = get(book, "calcPr");
    const xml = calc
      ? replace(book, new Map([[calc, setAttr(raw(calc), "fullCalcOnLoad", "1")]]))
      : insert(book, "<" + prefix(book) + 'calcPr fullCalcOnLoad="1"/>', [
          "oleSize",
          "customWorkbookViews",
          "pivotCaches",
          "smartTagPr",
          "smartTagTypes",
          "webPublishing",
          "fileRecoveryPr",
          "webPublishObjects",
          "extLst",
        ]);
    save(files, path, book, xml);
  }
  const after = readExcel(files);
  for (const [id, entry] of sheets) {
    const current = after.sheets.get(id)?.sheet.rowsWithCells;
    if (!current) throw new Error("Worksheet missing");
    for (const [r, line] of changes.get(entry) ?? []) {
      for (const [c, input] of line) {
        const style = formats[Number(entry.styleAt(r, c) ?? 0)]?.code ?? "General";
        const value = clean(input);
        const bool =
          attr(entry.rows.get(r)?.cells.get(c), "t") === "b" && /^(true|false)$/i.test(value);
        const number = bool ? undefined : numericInput(value, style, base);
        const expected = bool
          ? value.toUpperCase()
          : number === undefined
            ? value
            : formatNumber(Number(number), style, base).value;
        if ((current[r]?.[c]?.value ?? "") !== expected) throw new Error("Unexpected edited cell");
      }
    }
    for (const table of [entry.sheet.rowsWithCells, current]) {
      for (const [r, line] of Object.entries(table))
        for (const c of Object.keys(line)) {
          if (changes.get(entry)?.get(Number(r))?.has(Number(c))) continue;
          if (
            !isDeepStrictEqual(
              entry.sheet.rowsWithCells[Number(r)]?.[Number(c)],
              current[Number(r)]?.[Number(c)],
            )
          )
            throw new Error("Unexpected cell change");
        }
    }
  }
  return true;
}
