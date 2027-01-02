import { SettingsError } from "./errors";

export type LibraryMark =
  { type: "bold" | "italic" | "strike" } | { type: "link"; attrs: { href: string } };
export type LibraryDocNode = {
  type: string;
  attrs?: Record<string, string | number | boolean | number[] | null>;
  content?: LibraryDocNode[];
  text?: string;
  marks?: LibraryMark[];
};
export type LibraryDoc = { type: "doc"; content: LibraryDocNode[] };
export type SheetColumnType = "text" | "number" | "date" | "check" | "select";
export type LibrarySheet = {
  columns: { id: string; name: string; type: SheetColumnType; width: number; options?: string[] }[];
  rows: { id: string; cells: Record<string, string> }[];
};

const docLimit = "文書が大きすぎます。分けてください";
const sheetLimit = "表が大きすぎます。行や列、セルの文字を減らしてください";
function checkSize(value: unknown, mb: number, message: string) {
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new SettingsError(message);
  }
  if (new TextEncoder().encode(json).length > mb * 1024 * 1024) throw new SettingsError(message);
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function string(value: unknown) {
  return typeof value === "string" ? value.replace(/[\0\p{Cs}]/gu, "�") : "";
}

function integer(value: unknown, max = 2147483647) {
  return typeof value === "number" && Number.isSafeInteger(value)
    ? Math.min(max, Math.max(1, value))
    : 1;
}

function safeLink(href: string) {
  if (/[\s\p{Cc}\p{Cs}\\]/u.test(href) || href.replace(/^https:\/\//u, "").includes("//"))
    return false;
  if (href.startsWith("/")) return true;
  if (href.startsWith("mailto:")) return href.length > 7;
  if (!href.startsWith("https://")) return false;
  try {
    return !!new URL(href).hostname;
  } catch {
    return false;
  }
}

function marks(value: unknown) {
  const result: LibraryMark[] = [];
  if (!Array.isArray(value)) return result;
  for (const raw of value) {
    const { type, attrs } = object(raw);
    if (result.some((m) => m.type === type)) continue;
    if (type === "bold" || type === "italic" || type === "strike") result.push({ type });
    if (type === "link") {
      const { href } = object(attrs);
      if (typeof href === "string" && safeLink(href)) result.push({ type, attrs: { href } });
    }
  }
  return result;
}

function nodeAttrs(type: string, attrs: Record<string, unknown>): LibraryDocNode["attrs"] {
  switch (type) {
    case "heading":
      return { level: integer(attrs.level, 3) };
    case "orderedList":
      return { start: integer(attrs.start) };
    case "taskItem":
      return { checked: attrs.checked === true };
    case "tableHeader":
    case "tableCell":
      return {
        colspan: integer(attrs.colspan),
        rowspan: integer(attrs.rowspan),
        colwidth: Array.isArray(attrs.colwidth) ? attrs.colwidth.map((w) => integer(w)) : null,
      };
  }
  return undefined;
}

function fitTable(rows: LibraryDocNode[]) {
  // Infer the grid from the spans in each row. Ignore implausibly large spans when
  // measuring it, then constrain those spans to the inferred grid below.
  const width = rows.reduce((max, row) => {
    const count = row.content!.reduce((n, cell) => {
      const span = Number(cell.attrs?.colspan ?? 1);
      return n + (span <= 50 ? span : 1);
    }, 0);
    return Math.max(max, count);
  }, 0);
  const occupied = new Map<number, number>();
  // Leave room for every explicit cell in the rows a vertical merge would cover.
  const free = rows.map((row) => width - row.content!.length);
  for (const [y, row] of rows.entries()) {
    const cells = row.content!;
    let x = 0;
    for (const cell of cells) {
      while (x < width && (occupied.get(x) ?? 0) > y) x++;
      const attrs = cell.attrs!;

      const max = Math.max(1, free[y]! + 1);
      let span = 1;
      while (span < Math.min(max, Number(attrs.colspan)) && (occupied.get(x + span) ?? 0) <= y)
        span++;
      free[y]! -= span - 1;
      const limit = Math.min(rows.length - y, Number(attrs.rowspan));
      let height = 1;
      while (height < limit && free[y + height]! >= span) {
        free[y + height]! -= span;
        height++;
      }
      attrs.colspan = span;
      attrs.rowspan = height;
      if (Array.isArray(attrs.colwidth))
        attrs.colwidth = attrs.colwidth.length >= span ? attrs.colwidth.slice(0, span) : null;
      if (height > 1) for (let i = 0; i < span; i++) occupied.set(x + i, y + height);
      x += span;
    }
  }
}

const containers = new Set([
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "blockquote",
  "table",
  "tableRow",
  "tableHeader",
  "tableCell",
]);

function cleanNodes(value: unknown, depth: number): LibraryDocNode[] {
  if (depth > 20) throw new SettingsError(docLimit);
  const node = object(value);
  const { type } = node;
  const attrs = object(node.attrs);
  if (type === "text") {
    const text = string(node.text);
    const cleaned = marks(node.marks);
    return text ? [{ type, text, ...(cleaned.length ? { marks: cleaned } : {}) }] : [];
  }
  if (type === "image") {
    const { id } = attrs;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/u.test(id)) return [];
    return [{ type, attrs: { id, alt: string(attrs.alt) } }];
  }
  if (type === "horizontalRule" || type === "hardBreak") return [{ type }];
  const content = Array.isArray(node.content)
    ? node.content.flatMap((child) => cleanNodes(child, depth + 1))
    : [];
  if (typeof type !== "string" || !containers.has(type)) return content;
  if (type === "tableRow") {
    return [
      {
        type,
        content: content.filter((cell) => cell.type === "tableCell" || cell.type === "tableHeader"),
      },
    ];
  }
  if (type === "table") {
    const rows = content.filter((row) => row.type === "tableRow" && row.content?.length);
    fitTable(rows);
    return rows.length ? [{ type, content: rows }] : [];
  }
  const clean = nodeAttrs(type, attrs);
  return [{ type, ...(clean ? { attrs: clean } : {}), content }];
}

export function cleanDoc(value: unknown): LibraryDoc {
  checkSize(value, 1, docLimit);
  const content = cleanNodes(value, 0);
  const doc: LibraryDoc = {
    type: "doc",
    content: content.length ? content : [{ type: "paragraph", content: [] }],
  };
  checkSize(doc, 1, docLimit);
  return doc;
}

const types: SheetColumnType[] = ["text", "number", "date", "check", "select"];
export function cleanSheet(value: unknown): LibrarySheet {
  checkSize(value, 2, sheetLimit);
  const raw = object(value);
  if (!Array.isArray(raw.columns) || !raw.columns.length)
    throw new SettingsError("列を1つ以上追加してください");
  if (raw.columns.length > 50) throw new SettingsError("列を50列以内に減らしてください");
  if (!Array.isArray(raw.rows)) throw new SettingsError("行の形式を確認してください");
  if (raw.rows.length > 2000) throw new SettingsError("行を2,000行以内に減らしてください");
  const ids = new Set<string>();
  function id(value: unknown) {
    if (typeof value !== "string" || !/^[a-z0-9]{6,20}$/u.test(value) || ids.has(value))
      throw new SettingsError("行と列の識別子を確認してください");
    ids.add(value);
    return value;
  }
  const columns = raw.columns.map((input): LibrarySheet["columns"][number] => {
    const column = object(input);
    const type = types.find((t) => t === column.type);
    if (!type) throw new SettingsError("列の種類を確認してください");
    const width =
      typeof column.width === "number" && Number.isFinite(column.width)
        ? Math.round(column.width)
        : 160;
    const result: LibrarySheet["columns"][number] = {
      id: id(column.id),
      name: string(column.name),
      type,
      width: Math.max(60, Math.min(600, width)),
    };
    if (type === "select" && Array.isArray(column.options)) {
      if (column.options.length > 50) throw new SettingsError("選択肢を50個以内に減らしてください");
      const options = column.options.map(string);
      if (new Set(options).size !== options.length)
        throw new SettingsError("重複した選択肢を減らしてください");
      result.options = options;
    }
    return result;
  });
  const rows = raw.rows.map((input) => {
    const row = object(input);
    const values = object(row.cells);
    const cells: Record<string, string> = {};
    for (const column of columns) {
      if (!Object.hasOwn(values, column.id)) continue;
      const value = values[column.id];
      if (value === undefined || value === null || value === "") continue;
      if (typeof value !== "string") throw new SettingsError("セルの値を文字で入力してください");
      if ([...value].length > 10000)
        throw new SettingsError("セルの文字を10,000字以内に減らしてください");
      cells[column.id] = string(value);
    }
    return { id: id(row.id), cells };
  });
  const sheet = { columns, rows };
  checkSize(sheet, 2, sheetLimit);
  return sheet;
}

function searchText(text: string) {
  return [...text].slice(0, 100000).join("");
}

export function docText(doc: LibraryDoc, plain = false) {
  function text(node: LibraryDocNode): string {
    if (node.type === "hardBreak") return "\n";
    if (plain && ["embed", "iframe", "video", "audio"].includes(node.type)) return "";
    if (node.type === "image") return plain ? "" : String(node.attrs?.alt ?? "");
    if (node.type === "text") return node.text ?? "";
    const separator =
      node.type === "paragraph" || node.type === "heading"
        ? ""
        : node.type === "tableRow"
          ? " "
          : "\n";
    return (node.content ?? []).map(text).join(separator);
  }
  return plain ? text(doc) : searchText(text(doc));
}

export function sheetText(sheet: LibrarySheet, plain = false) {
  const lines = [sheet.columns.map((c) => c.name).join(" ")];
  for (const row of sheet.rows)
    lines.push(sheet.columns.map((c) => row.cells[c.id] ?? "").join(" "));
  return plain ? lines.join("\n") : searchText(lines.join("\n"));
}

export function docImages(doc: LibraryDoc) {
  const ids = new Set<string>();
  function visit(node: LibraryDocNode) {
    if (node.type === "image" && typeof node.attrs?.id === "string") ids.add(node.attrs.id);
    node.content?.forEach(visit);
  }
  visit(doc);
  return [...ids];
}

export function emptySheet(makeId: () => string): LibrarySheet {
  return cleanSheet({
    columns: Array.from({ length: 3 }, (_, i) => ({
      id: makeId(),
      name: "列 " + (i + 1),
      type: "text",
      width: 160,
    })),
    rows: Array.from({ length: 5 }, () => ({ id: makeId(), cells: {} })),
  });
}

const text = (value: string) => ({ type: "text", text: value });
const line = () => ({ type: "paragraph", content: [] });
const bullets = () => ({
  type: "bulletList",
  content: [{ type: "listItem", content: [line()] }],
});
const steps = () => ({
  type: "orderedList",
  attrs: { start: 1 },
  content: [{ type: "listItem", content: [line()] }],
});
const checks = () => ({
  type: "taskList",
  content: [{ type: "taskItem", attrs: { checked: false }, content: [line()] }],
});

/** Each part is a heading and the empty place to write under it. */
function template(...parts: [string, LibraryDocNode][]) {
  return cleanDoc({
    type: "doc",
    content: parts.flatMap(([title, place]) => [
      { type: "heading", attrs: { level: 2 }, content: [text(title)] },
      place,
    ]),
  });
}

export const LIBRARY_TEMPLATES = {
  blank: template(),
  minutes: template(
    ["日時・場所", line()],
    ["出席者", line()],
    ["議題", bullets()],
    ["決定事項", bullets()],
    ["次にすること", checks()],
  ),
  manual: template(
    ["目的", line()],
    ["準備する物", bullets()],
    ["手順", steps()],
    ["確認すること", checks()],
  ),
  rule: template(
    ["第1条（目的）", line()],
    ["第2条（適用範囲）", line()],
    ["第3条（遵守事項）", steps()],
    ["附則", line()],
  ),
};
export type LibraryTemplate = keyof typeof LIBRARY_TEMPLATES;
