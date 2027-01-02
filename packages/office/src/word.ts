import { invalid, large } from "./errors";
import { child, children, is, part, raw, relations, walk, W, wrap, type Xml } from "./xml";
import { val, wa, wordStyles } from "./styles";
import type { WordNode, OfficeNote, WordDoc, WordMark } from "./types";

type Format = ReturnType<ReturnType<typeof wordStyles>["paragraph"]>;
export type Letter = { text: string; marks: WordMark[]; style: Xml | undefined };
export type Source = {
  xml: Xml;
  node: WordNode;
  chunk?: string;
  format?: Format;
  letters?: Letter[];
  anchors?: Xml[];
  grid?: Xml[][];
};
function plain(node: Xml): string {
  if (is(node, "del") || is(node, "moveFrom")) return "";
  if (is(node, "t")) return node.text;
  if (is(node, "tab")) return "\t";
  if (is(node, "br")) return "\n";
  return node.children.map(plain).join("");
}
function has(node: Xml, name: string) {
  return [...walk(node)].some((n) => is(n, name));
}
function label(node: Xml) {
  if (is(node, "sdt"))
    return val(child(child(node, "sdtPr"), "docPartObj"), "docPartGallery") === "Table of Contents"
      ? "目次"
      : "入力欄";
  if (is(node, "tbl")) return "表";
  return "編集できない部分";
}
function inline(node: Xml, notes: Map<string, string>) {
  if (is(node, "drawing") || is(node, "pict")) {
    if (has(node, "txbxContent")) return ["テキストボックス", plain(node)];
    if ([...walk(node)].some((n) => n.tag.local === "pic" || n.tag.local === "imagedata"))
      return ["画像", ""];
    return ["図形", ""];
  }
  if (is(node, "footnoteReference") || is(node, "endnoteReference"))
    return ["脚注", notes.get(node.tag.local + wa(node, "id")) ?? ""];
  if (is(node, "fldSimple")) return ["差し込みの欄", plain(node)];
  if (is(node, "hyperlink")) return ["リンク", plain(node)];
  if (is(node, "ruby")) return ["ルビ", plain(child(node, "rubyBase") ?? node)];
  if (node.tag.local === "oMath" || node.tag.local === "oMathPara")
    return [
      "数式",
      [...walk(node)]
        .filter((n) => n.tag.local === "t")
        .map((n) => n.text)
        .join(""),
    ];
  if (is(node, "br") && ["page", "column"].includes(wa(node, "type") ?? ""))
    return ["改ページ", ""];
  if (is(node, "sdt")) return ["入力欄", plain(node)];
  return;
}
function visible(node: Xml): Xml[] {
  if (is(node, "del") || is(node, "moveFrom")) return [];
  if (["ins", "moveTo", "smartTag", "customXml"].some((name) => is(node, name)))
    return node.children.flatMap(visible);
  return [node];
}
function fields(node: Xml) {
  return [...walk(node)].filter((n) => is(n, "fldChar")).map((n) => wa(n, "fldCharType"));
}
function fieldTitle(nodes: Xml[]) {
  return nodes.some((n) =>
    [...walk(n)].some((item) => is(item, "instrText") && /\bTOC\b/i.test(item.text)),
  )
    ? "目次"
    : "差し込みの欄";
}
export function readWord(files: Map<string, Uint8Array>) {
  const path = relations(files)("officeDocument") ?? invalid();
  const root = part(files, path, W, "document"),
    body = child(root, "body") ?? invalid();
  const rel = relations(files, path),
    styles = wordStyles(files, rel);
  const notes: OfficeNote[] = [];
  const footnotes = new Map<string, string>();
  for (const name of ["footnote", "endnote"]) {
    const file = rel(name + "s");
    if (file)
      for (const item of children(part(files, file, W, name + "s"), name))
        footnotes.set(name + "Reference" + wa(item, "id"), plain(item));
  }
  const ids = new Map<Xml, number>();
  let revisions = 0,
    comments = 0,
    paragraphs = 0;
  for (const node of walk(body)) {
    ids.set(node, ids.size + 1);
    if (node.tag.uri !== W) continue;
    if (is(node, "p") && ++paragraphs > 5000) large();
    if (
      ["ins", "del", "moveFrom", "moveTo"].includes(node.tag.local) ||
      node.tag.local.endsWith("PrChange")
    )
      revisions++;
    if (is(node, "commentReference")) comments++;
  }
  if (revisions) notes.push({ label: "変更履歴", count: revisions });
  if (comments) notes.push({ label: "コメント", count: comments });
  const sources = new Map<number, Source>();
  function add(xml: Xml, type: string, attrs: Record<string, unknown> = {}, content?: WordNode[]) {
    const src = ids.get(xml)!;
    const node: WordNode = { type, attrs: { src, ...attrs }, ...(content && { content }) };
    const source: Source = { node, xml };
    sources.set(src, source);
    return source;
  }
  function locked(nodes: Xml[], title: string) {
    const first = nodes[0]!;
    const src = add(first, "locked", {
      label: title,
      text: nodes.map(plain).join("\n").slice(0, 2000),
    });
    src.chunk = first.source.slice(first.start, nodes.at(-1)!.end);
    return src.node;
  }
  function paragraph(xml: Xml) {
    const format = styles.paragraph(child(xml, "pPr"));
    const src = ids.get(xml)!;
    const { align, indent, num, level } = format;
    const content: WordNode[] = [],
      letters: Letter[] = [],
      anchors: Xml[] = [];
    const source = add(
      xml,
      level ? "heading" : "paragraph",
      { like: src, num, align, indent, ...(level && { level }) },
      content,
    );
    Object.assign(source, { format, letters, anchors });
    function append(text: string, style: Xml | undefined) {
      if (!text) return;
      const marks = format.effective(style);
      for (const char of text) letters.push({ text: char, marks, style });
      const last = content.at(-1);
      if (last?.type === "text" && JSON.stringify(last.marks ?? []) === JSON.stringify(marks))
        last.text += text;
      else content.push({ type: "text", text, ...(marks.length && { marks }) });
    }
    let depth = 0,
      result = false;
    let field: Xml | undefined;
    let fragments: string[] = [],
      value = "";
    function keep(item: Xml, title: string, text: string, chunk: string) {
      const piece = add(item, "keep", { label: title, text });
      piece.chunk = chunk;
      content.push(piece.node);
    }
    function read(item: Xml, run?: Xml) {
      const style = child(run, "rPr");
      const chunk = run ? wrap(run, raw(style) + raw(item)) : raw(item);
      if (
        is(item, "bookmarkStart") ||
        is(item, "bookmarkEnd") ||
        is(item, "commentRangeStart") ||
        is(item, "commentRangeEnd") ||
        is(item, "commentReference")
      ) {
        anchors.push(item);
        return;
      }
      if (is(item, "r")) {
        for (const n of item.children.flatMap(visible)) if (!is(n, "rPr")) read(n, item);
        return;
      }
      if (is(item, "fldChar") && wa(item, "fldCharType") === "begin") {
        if (!depth) {
          field = item;
          fragments = [];
          value = "";
          result = false;
        }
        depth++;
      }
      if (depth) {
        fragments.push(chunk);
        if (is(item, "fldChar") && wa(item, "fldCharType") === "separate" && depth === 1)
          result = true;
        if (result) value += plain(item);
        if (is(item, "fldChar") && wa(item, "fldCharType") === "end" && !--depth)
          keep(field!, "差し込みの欄", value, fragments.join(""));
        return;
      }
      const info = inline(item, footnotes);
      if (info) {
        keep(item, info[0]!, info[1]!, chunk);
        return;
      }
      if (is(item, "t")) append(item.text, style);
      else if (is(item, "tab")) append("\t", style);
      else if (is(item, "br") || is(item, "cr")) content.push({ type: "hardBreak" });
      else if (is(item, "noBreakHyphen")) append("‑", style);
      else if (is(item, "sym")) {
        const code = parseInt(wa(item, "char") ?? "", 16);
        append(
          code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
            ? String.fromCodePoint(code)
            : "□",
          style,
        );
      } else if (
        !is(item, "pPr") &&
        !is(item, "rPr") &&
        !is(item, "instrText") &&
        !is(item, "fldChar") &&
        !is(item, "proofErr") &&
        !is(item, "lastRenderedPageBreak")
      ) {
        keep(item, "編集できない部分", plain(item), chunk);
      }
    }
    for (const node of xml.children.flatMap(visible)) read(node);
    return source.node;
  }
  function table(xml: Xml): WordNode {
    const rows = children(xml, "tr");
    if (
      !rows.length ||
      rows.some((row) => has(row, "gridBefore") || has(row, "gridAfter") || has(row, "tbl"))
    )
      return locked([xml], "表");
    const widths = children(child(xml, "tblGrid"), "gridCol").map((col) =>
      Math.round(Number(wa(col, "w")) / 15),
    );
    const grid: Xml[][] = [];
    const cells: WordNode[][] = [];

    let count = 0;
    for (const [i, row] of rows.entries()) {
      const line: Xml[] = [],
        nodes: WordNode[] = [];
      grid.push(line);
      cells.push(nodes);
      for (const cell of children(row, "tc")) {
        const props = child(cell, "tcPr"),
          span = Number(val(props, "gridSpan") ?? 1);
        if (!Number.isInteger(span) || span < 1 || span > 10000 || line.length + span > 10000)
          return locked([xml], "表");
        const merge = child(props, "vMerge");
        const start = line.length;
        if (merge && wa(merge, "val") !== "restart") {
          const previous = grid[i - 1]?.[start];
          if (
            !previous ||
            grid[i - 1]?.[start - 1] === previous ||
            grid[i - 1]?.[start + span] === previous
          )
            return locked([xml], "表");
          const top = sources.get(ids.get(previous)!)?.node.attrs;
          if (!top || top.colspan !== span) return locked([xml], "表");
          top.rowspan = Number(top.rowspan) + 1;
          line.push(...Array<Xml>(span).fill(previous));
          continue;
        }
        const colwidth = widths.slice(start, start + span);
        const node = add(
          cell,
          "tableCell",
          {
            colspan: span,
            rowspan: 1,
            colwidth: colwidth.length === span && colwidth.every((n) => n > 0) ? colwidth : null,
          },
          blocks(cell),
        ).node;
        nodes.push(node);

        line.push(...Array<Xml>(span).fill(cell));
      }
      if (!line.length || (i && count !== line.length)) return locked([xml], "表");
      if ((i + 1) * line.length > 300000) large();
      count = line.length;
    }
    const source = add(
      xml,
      "table",
      {},
      rows.map((row, i) => add(row, "tableRow", {}, cells[i]).node),
    );
    source.grid = grid;
    return source.node;
  }
  function blocks(parent: Xml) {
    const nodes = parent.children
      .flatMap(visible)
      .filter((n) => !is(n, "sectPr") && !is(n, "tcPr"));
    const content: WordNode[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      if (is(node, "p")) {
        let depth = 0;
        for (const type of fields(node)) depth += type === "begin" ? 1 : type === "end" ? -1 : 0;
        if (depth > 0) {
          const start = i;
          while (depth > 0 && i + 1 < nodes.length) {
            for (const type of fields(nodes[++i]!))
              depth += type === "begin" ? 1 : type === "end" ? -1 : 0;
          }
          const group = nodes.slice(start, i + 1);
          content.push(locked(group, fieldTitle(group)));
        } else content.push(paragraph(node));
      } else if (is(node, "tbl")) content.push(table(node));
      else content.push(locked([node], label(node)));
    }
    return content;
  }
  const doc: WordDoc = { type: "doc", content: blocks(body) };
  return {
    root,
    body,
    path,
    sources,
    styles,
    view: { kind: "word" as const, doc, numbering: styles.numbering, notes },
  };
}
