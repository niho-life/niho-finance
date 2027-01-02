import { createElement as h, type ReactNode } from "react";
import { Document, Image, Link, Page, Path, Rect, Svg, Text, View } from "@react-pdf/renderer";
import { SettingsError } from "@niho-finance/db";
import type {
  LibraryDoc,
  LibraryDocNode,
  LibrarySheet,
  SheetColumnType,
} from "@niho-finance/db/library-body";
import { tableCells } from "@niho-finance/office";
import { renderPdf } from "../pdf/render";
import { PDF_COLORS, PDF_FONT_SIZES, pdfStyles } from "../pdf/styles";
import { displayCell } from "./sheet";

type Images = ReadonlyMap<string, { bytes: Uint8Array; width: number; height: number }>;
type Cell = {
  value: ReactNode;
  width: number;
  /** About how many lines of text it takes. */
  lines: number;
  align?: "right" | "center";
  above?: boolean;
  below?: boolean;
};

// The server does nothing else while it lays out a PDF: these take about three seconds.
const MAX_CELLS = 10_000;
const MAX_COLUMNS = 20;
const MAX_BLOCKS = 1_500;
/** The time of a page grows with the rows that are left, so a long sheet is laid out in parts. */
const ROWS_AT_ONCE = 200;
/** A row goes to the next page as a whole, except one that could be longer than a page. */
const ROW_LINES = 30;
/** What A4 leaves between the margins, in points. */
const PAGE = { portrait: 523, landscape: 770 };

const linesOf = (characters: number, width: number) =>
  Math.ceil((characters * PDF_FONT_SIZES.body) / Math.max(PDF_FONT_SIZES.body, width));

/** Drawn, because the font has no such letters. */
function tick(boxed: boolean, checked: boolean) {
  const line = { stroke: PDF_COLORS.text, fill: "none" };
  return h(
    Svg,
    { viewBox: "0 0 12 12", style: { width: 9, height: 9, marginTop: 2 } },
    boxed ? h(Rect, { x: 0.5, y: 0.5, width: 11, height: 11, strokeWidth: 0.8, ...line }) : null,
    checked ? h(Path, { d: "M2.8 6.2 5.2 8.6 9.4 3.6", strokeWidth: 1.4, ...line }) : null,
  );
}

/** `above` and `below` leave out the lines inside a cell that takes more than one row. */
function row(cells: Cell[], { header = false, fixed = false, key }: RowOptions) {
  const total = cells.reduce((sum, { width }) => sum + width, 0);
  return h(
    View,
    {
      key,
      // Even `fixed: false` keeps react-pdf from moving the row to the next page.
      ...(fixed && { fixed }),
      wrap: cells.some(({ lines }) => lines > ROW_LINES),
      style: { flexDirection: "row" },
    },
    ...cells.map(({ value, width, align, above, below }, i) =>
      h(
        View,
        {
          key: i,
          style: {
            width: `${(width / total) * 100}%`,
            // A line with no text in it is as high as the others.
            minHeight: 20,
            borderWidth: 0.5,
            ...(above && { borderTopWidth: 0 }),
            ...(below && { borderBottomWidth: 0 }),
            borderColor: PDF_COLORS.border2,
            ...(header && { backgroundColor: PDF_COLORS.fill }),
            ...(align === "center" && { alignItems: "center" }),
            padding: 3,
          },
        },
        typeof value === "string"
          ? h(
              Text,
              {
                style: {
                  ...(header && pdfStyles.bold),
                  ...(align === "right" && { textAlign: "right" }),
                },
              },
              value,
            )
          : value,
      ),
    ),
  );
}
type RowOptions = { header?: boolean; fixed?: boolean; key: number };

const isText = ({ type }: LibraryDocNode) => type === "paragraph" || type === "heading";

function blocksIn(nodes: readonly LibraryDocNode[] = []): number {
  return nodes.reduce((sum, node) => sum + (isText(node) ? 1 : blocksIn(node.content)), 0);
}

function documentBody(doc: LibraryDoc, images: Images) {
  const pictureOf = ({ attrs }: LibraryDocNode, width: number) => {
    const picture = images.get(String(attrs?.id));
    if (!picture) return null;
    const scale = Math.min(1, width / picture.width, 650 / picture.height);
    return { ...picture, width: picture.width * scale, height: picture.height * scale };
  };
  function lines(node: LibraryDocNode, width: number): number {
    if (node.type === "image")
      return (pictureOf(node, width)?.height ?? 0) / (PDF_FONT_SIZES.body * 1.5);
    const children = node.content ?? [];
    if (!isText(node)) return children.reduce((sum, child) => sum + lines(child, width), 0);
    const text = children.map((c) => (c.type === "hardBreak" ? "\n" : (c.text ?? ""))).join("");
    // The space under it is about half a line.
    return text
      .split("\n")
      .reduce((sum, line) => sum + Math.max(1, linesOf(line.length, width)), 0.5);
  }
  function inline(node: LibraryDocNode, key: number): ReactNode {
    if (node.type === "hardBreak") return "\n";
    const has = (type: string) => node.marks?.some((m) => m.type === type);
    const link = node.marks?.find((m) => m.type === "link");
    const style = {
      ...(has("bold") && pdfStyles.bold),
      ...(has("strike") && { textDecoration: "line-through" as const }),
    };
    return link
      ? h(Link, { key, src: link.attrs.href, style }, node.text)
      : h(Text, { key, style }, node.text);
  }
  function block(node: LibraryDocNode, key: number, width: number): ReactNode {
    const children = node.content ?? [];
    const inside = (nodes: LibraryDocNode[] | undefined, width: number) =>
      (nodes ?? []).map((child, i) => block(child, i, width));
    switch (node.type) {
      case "heading":
        return h(
          Text,
          {
            key,
            minPresenceAhead: 30,
            style: { ...pdfStyles.heading, fontSize: 18 - Number(node.attrs?.level ?? 1) * 2 },
          },
          ...children.map(inline),
        );
      case "paragraph":
        return h(Text, { key, style: { marginBottom: 5 } }, ...children.map(inline));
      case "horizontalRule":
        return h(View, {
          key,
          style: { borderBottomWidth: 1, borderColor: PDF_COLORS.border2, marginVertical: 5 },
        });
      case "image": {
        const picture = pictureOf(node, width);
        if (!picture) return h(Text, { key }, String(node.attrs?.alt ?? ""));
        return h(Image, {
          key,
          src: Buffer.from(picture.bytes),
          style: { width: picture.width, height: picture.height, marginBottom: 5 },
        });
      }
      case "orderedList":
      case "bulletList":
      case "taskList":
        return h(
          View,
          { key, style: { paddingLeft: 12 } },
          ...children.map((item, i) =>
            h(
              View,
              { key: i, style: { flexDirection: "row" } },
              h(
                View,
                { style: { marginRight: 6 } },
                node.type === "taskList"
                  ? tick(true, item.attrs?.checked === true)
                  : h(
                      Text,
                      {},
                      node.type === "orderedList" ? `${Number(node.attrs?.start ?? 1) + i}.` : "•",
                    ),
              ),
              h(View, { style: { flex: 1 } }, ...inside(item.content, width - 30)),
            ),
          ),
        );
      case "table": {
        const { widths, rows } = tableCells(children);
        const point = width / widths.reduce((sum, each) => sum + each, 0);
        return h(
          View,
          { key, style: { marginBottom: 8 } },
          ...rows.map((cells, y) => {
            let x = 0;
            return row(
              cells.map(({ node: cell, span, line, down }) => {
                const wide = widths.slice(x, (x += span)).reduce((sum, each) => sum + each, 0);
                const room = wide * point - 7;
                return {
                  value: line ? null : h(View, {}, ...inside(cell.content, room)),
                  width: wide,
                  lines: line ? 0 : lines(cell, room),
                  above: line > 0,
                  below: line < down - 1,
                };
              }),
              { header: cells.every(({ node: cell }) => cell.type === "tableHeader"), key: y },
            );
          }),
        );
      }
      case "blockquote":
        return h(
          View,
          {
            key,
            style: {
              marginBottom: 5,
              paddingLeft: 10,
              borderLeftWidth: 2,
              borderColor: PDF_COLORS.border2,
            },
          },
          ...inside(children, width - 12),
        );
      default:
        return h(View, { key }, ...inside(children, width));
    }
  }
  return doc.content.map((node, i) => block(node, i, PAGE.portrait));
}

const ALIGN: Partial<Record<SheetColumnType, "right" | "center">> = {
  number: "right",
  check: "center",
};

function sheetRows({ columns, rows }: LibrarySheet, width: number) {
  const point = width / columns.reduce((sum, column) => sum + column.width, 0);
  return rows.map(({ cells }, key) =>
    row(
      columns.map((column) => {
        const value = displayCell(column.type, cells[column.id] ?? "");
        const align = ALIGN[column.type];
        return {
          value: column.type === "check" && value === "✓" ? tick(false, true) : value,
          width: column.width,
          lines: value
            .split("\n")
            .reduce(
              (sum, line) => sum + Math.max(1, linesOf(line.length, column.width * point)),
              0,
            ),
          ...(align && { align }),
        };
      }),
      { key },
    ),
  );
}

export function createPdf({
  title,
  ...input
}: { title: string } & ({ doc: LibraryDoc; images: Images } | { sheet: LibrarySheet })) {
  const sheet = "sheet" in input ? input.sheet : null;
  const orientation = sheet && sheet.columns.length > 7 ? "landscape" : "portrait";
  const parts: ReactNode[][] = [];
  if (sheet) {
    const { columns, rows } = sheet;
    if (columns.length > MAX_COLUMNS || columns.length * rows.length > MAX_CELLS)
      throw new SettingsError("PDF にするには大きい表です。Excel か CSV を選んでください");
    const body = sheetRows(sheet, PAGE[orientation]);
    const names = columns.map(({ name, width, type }) => {
      const align = ALIGN[type];
      return { value: name, width, lines: 1, ...(align && { align }) };
    });
    for (let i = 0; i === 0 || i < body.length; i += ROWS_AT_ONCE)
      // On every page.
      parts.push([
        row(names, { header: true, fixed: true, key: -1 }),
        ...body.slice(i, i + ROWS_AT_ONCE),
      ]);
  } else if ("doc" in input) {
    if (blocksIn(input.doc.content) > MAX_BLOCKS)
      throw new SettingsError("PDF にするには長い文書です。Word を選んでください");
    parts.push(documentBody(input.doc, input.images));
  }
  return renderPdf(
    h(
      Document,
      { title },
      ...parts.map((part, i) =>
        h(
          Page,
          { key: i, size: "A4", orientation, style: pdfStyles.page },
          i === 0 ? h(Text, { style: { ...pdfStyles.title, marginBottom: 8 } }, title) : null,
          ...part,
          h(Text, {
            fixed: true,
            style: pdfStyles.footer,
            render: ({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`,
          }),
        ),
      ),
    ),
  );
}
