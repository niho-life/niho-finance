import { isDeepStrictEqual } from "node:util";
import iconv from "iconv-lite";
import { checkSize, invalid, large, OfficeError } from "./errors";
import type { OfficeEdit } from "./types";

type Edit = Extract<OfficeEdit, { kind: "csv" | "text" }>;
function decode(bytes: Uint8Array) {
  if ((bytes[0] === 255 && bytes[1] === 254) || (bytes[0] === 254 && bytes[1] === 255)) invalid();
  const bom = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191;
  const data = bom ? bytes.subarray(3) : bytes;
  try {
    return {
      text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data),
      encoding: "UTF-8" as const,
      bom,
    };
  } catch {
    if (bom) invalid();
    return {
      text: new TextDecoder("shift_jis", { fatal: true }).decode(data),
      encoding: "Shift_JIS" as const,
      bom,
    };
  }
}
function encode(text: string, { encoding, bom }: ReturnType<typeof decode>) {
  if (encoding === "UTF-8") return new TextEncoder().encode((bom ? "\ufeff" : "") + text);
  const bytes = iconv.encode(text, "cp932");
  if (new TextDecoder("shift_jis").decode(bytes) !== text) {
    const missing = new Set<string>();
    for (const c of text) {
      if (iconv.decode(iconv.encode(c, "cp932"), "cp932") !== c) missing.add(c);
      if (missing.size === 3) break;
    }
    if (!missing.size) invalid();
    throw new OfficeError("Shift_JIS にない文字があります: " + [...missing].join("、"));
  }
  return bytes;
}
function newline(text: string) {
  const counts = new Map<string, number>();
  for (const match of text.matchAll(/\r\n|\n|\r/g))
    counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "\n";
}
function csv(text: string) {
  const rows: { values: string[]; fields: string[]; end: string }[] = [];
  let pos = 0,
    total = 0;
  while (pos < text.length) {
    const values: string[] = [],
      fields: string[] = [];
    let end = "";
    while (true) {
      const start = pos;
      const quoted = text[pos] === '"';
      if (quoted) {
        pos++;
        while (true) {
          const close = text.indexOf('"', pos);
          if (close < 0) invalid();
          pos = close + 1;
          if (text[pos] !== '"') break;
          pos++;
        }
      } else {
        while (pos < text.length && !",\r\n".includes(text[pos]!)) pos++;
      }
      const field = text.slice(start, pos);
      fields.push(field);
      values.push(quoted ? field.slice(1, -1).replaceAll('""', '"') : field);
      checkSize(rows.length + 1, values.length, ++total);
      if (text[pos] === ",") {
        pos++;
        continue;
      }
      if (pos < text.length) {
        if (!"\r\n".includes(text[pos]!)) invalid();
        end = text.startsWith("\r\n", pos) ? "\r\n" : text[pos]!;
        pos += end.length;
      }
      break;
    }
    rows.push({ values, fields, end });
  }
  return rows;
}
function writeCsv(text: string, edit: Extract<Edit, { kind: "csv" }>) {
  const original = csv(text);
  const eol = newline(original.map((row) => row.end).join(""));
  const trailing = !!original.at(-1)?.end;
  const width = original.reduce((max, r) => Math.max(max, r.values.length), 0);
  const seen = new Set<number>();
  checkSize(edit.rows.length, edit.columns.length, 0);
  if (edit.rows.length && !edit.columns.length) invalid();
  for (const col of edit.columns) {
    if (col === null) continue;
    if (!Number.isInteger(col) || col < 0 || col >= width || seen.has(col)) invalid();
    seen.add(col);
  }
  let count = 0;
  const expected: string[][] = [];
  const result = edit.rows
    .map(({ from, cells }, i) => {
      const row = from === null ? undefined : (original[from] ?? invalid());
      if (!row && !cells) invalid();
      const values = edit.columns.map(
        (col, j) => cells?.[j] ?? (col === null ? "" : (row?.values[col] ?? "")),
      );
      if (cells && cells.length > values.length) invalid();
      let length = values.length;
      while (length > 1 && values[length - 1] === "") {
        const col = edit.columns[length - 1];
        if (col === null || col === undefined || row?.values[col] !== undefined) break;
        length--;
      }
      checkSize(i + 1, length, (count += length));
      expected.push(values.slice(0, length));
      const fields = values.slice(0, length).map((value, j) => {
        const col = edit.columns[j];
        const before = col === null || col === undefined ? undefined : row?.fields[col];
        if (col !== null && col !== undefined && before !== undefined && value === row?.values[col])
          return before;
        return before?.startsWith('"') || /[",\r\n]/.test(value)
          ? '"' + value.replaceAll('"', '""') + '"'
          : value;
      });
      const line = fields.join(",");
      const last = i === edit.rows.length - 1;
      if (last && !trailing && !line && fields.length === 1) return '""';
      return line + (!last || trailing ? row?.end || eol : "");
    })
    .join("");
  if (
    !isDeepStrictEqual(
      csv(result).map((row) => row.values),
      expected,
    )
  )
    throw new Error("Unexpected CSV content");
  return result;
}
export function readText(kind: "csv" | "text", bytes: Uint8Array) {
  if (kind === "text" && bytes.length > 2 * 1024 * 1024) large();
  const { text, encoding } = decode(bytes);
  return kind === "csv"
    ? { kind, encoding, rows: csv(text).map((row) => row.values) }
    : { kind, encoding, text: text.replace(/\r\n?/g, "\n") };
}
export function writeText(original: Uint8Array, edit: Edit) {
  if (edit.kind === "text" && original.length > 2 * 1024 * 1024) large();
  const info = decode(original);
  const { text } = info;
  if (edit.kind === "text" && text.replace(/\r\n?/g, "\n") === edit.text) return original;
  const result =
    edit.kind === "csv" ? writeCsv(text, edit) : edit.text.replace(/\r\n?|\n/g, newline(text));
  if (result === text) return original;
  const bytes = encode(result, info);
  if (edit.kind === "text" && bytes.length > 2 * 1024 * 1024) large();
  if (decode(bytes).text !== result) invalid();
  return bytes;
}
