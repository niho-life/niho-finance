import { isDeepStrictEqual } from "node:util";
import { clean, invalid, large, OfficeError } from "./errors";
import { markTypes, marks, wa } from "./styles";
import {
  child,
  children,
  escape,
  is,
  parse,
  raw,
  replace,
  save,
  walk,
  W,
  wrap,
  type Xml,
} from "./xml";
import { readWord, type Source, type Letter } from "./word";
import type { WordDoc, WordNode, WordMark } from "./types";

const rOrder =
  "rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange";
const pOrder =
  "pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange";
const cOrder =
  "cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign hideMark headers cellIns cellDel cellMerge tcPrChange";
const tag = (name: string, attrs = "", inner?: string) =>
  "<w:" +
  name +
  ' xmlns:w="' +
  W +
  '"' +
  attrs +
  (inner === undefined ? "/>" : ">" + inner + "</w:" + name + ">");
const val = (name: string, value: string) => tag(name, ' w:val="' + value + '"');
function properties(
  node: Xml | undefined,
  name: string,
  order: string,
  changes: Map<string, string>,
) {
  const keys = order.split(" ");
  const items =
    node?.children
      .filter((n) => n.tag.uri !== W || !changes.has(n.tag.local))
      .map((n) => ({ name: n.tag.local, xml: raw(n) })) ?? [];
  for (const [key, xml] of changes) {
    if (!xml) continue;
    const index = items.findIndex((n) => keys.indexOf(n.name) > keys.indexOf(key));
    items.splice(index < 0 ? items.length : index, 0, { name: key, xml });
  }
  if (node && !Array.from(changes).some(([key, value]) => value || child(node, key)))
    return raw(node);
  const content = items.map((n) => n.xml).join("");
  return node ? wrap(node, content) : content ? tag(name, "", content) : "";
}
function paragraphProps(
  source: Source | undefined,
  fresh: boolean,
  remove: boolean,
  inherit: boolean,
) {
  const props = child(source?.xml, "pPr");
  const changes = new Map([["pPrChange", ""]]);
  if (fresh) {
    changes.set("sectPr", "");
    const run = child(props, "rPr");
    if (run)
      changes.set(
        "rPr",
        replace(
          run,
          new Map(run.children.filter((n) => is(n, "ins") || is(n, "del")).map((n) => [n, ""])),
        ),
      );
  }
  if (inherit || remove)
    changes.set(
      "numPr",
      remove && source?.format?.styleNum ? tag("numPr", "", val("numId", "0")) : "",
    );
  return properties(props, "pPr", pOrder, changes);
}
function runProps(style: Xml | undefined, original: WordMark[], wanted: WordMark[]) {
  const changes = new Map<string, string>();
  for (const type of markTypes) {
    const active = wanted.some((m) => m.type === type);
    if (active === original.some((m) => m.type === type)) continue;
    const name = marks[type];
    const value = active ? (name === "u" ? "single" : "1") : name === "u" ? "none" : "0";
    changes.set(name, val(name, value));
    if (name === "b" || name === "i") changes.set(name + "Cs", val(name + "Cs", value));
  }
  return changes.size ? properties(style, "rPr", rOrder, changes) : raw(style);
}
function compare(nodes: WordNode[]): unknown[] {
  const result: unknown[] = [];
  for (const node of nodes) {
    if (node.type === "text") {
      const marks = markTypes.filter((type) => node.marks?.some((m) => m.type === type)).join(",");
      const last = result.at(-1);
      if (Array.isArray(last) && last[0] === marks) last[1] += node.text ?? "";
      else result.push([marks, node.text]);
    } else if (node.type === "keep" || node.type === "locked")
      result.push([node.type, node.attrs?.label, node.attrs?.text]);
    else if (node.type === "hardBreak") result.push(node.type);
    else if (node.type === "tableCell")
      result.push([
        node.type,
        node.attrs?.colspan,
        node.attrs?.rowspan,
        compare(node.content ?? []),
      ]);
    else
      result.push([node.type === "heading" ? "paragraph" : node.type, compare(node.content ?? [])]);
  }
  return result;
}
function unchanged(original: WordNode[], edit: WordNode[]): boolean {
  if (original.length !== edit.length) return false;
  return original.every((n, i) => {
    const item = edit[i]!;
    if (
      n.type !== item.type ||
      n.attrs?.src !== item.attrs?.src ||
      (n.attrs?.num && item.attrs?.num === null)
    )
      return false;
    if (
      n.type === "tableCell" &&
      (n.attrs?.rowspan !== item.attrs?.rowspan || n.attrs?.colspan !== item.attrs?.colspan)
    )
      return false;
    if (n.type === "text") return isDeepStrictEqual(compare([n]), compare([item]));
    return unchanged(n.content ?? [], item.content ?? []);
  });
}
function characters(nodes: WordNode[]) {
  return nodes.flatMap((n) => (n.type === "text" ? [...n.text!] : []));
}
function writeRuns(
  nodes: WordNode[],
  source: Source | undefined,
  fresh: boolean,
  keep: (n: WordNode) => string,
) {
  const old = source?.letters ?? [],
    text = characters(nodes);
  let left = 0,
    right = 0;
  while (left < text.length && old[left]?.text === text[left]) left++;
  while (
    right < text.length - left &&
    right < old.length - left &&
    old[old.length - 1 - right]?.text === text[text.length - 1 - right]
  )
    right++;
  function letter(i: number): Letter | undefined {
    if (i < left) return old[i];
    if (i >= text.length - right) return old[old.length - text.length + i];
    return fresh ? old[0] : old[Math.max(0, left - 1)];
  }
  let output = "",
    buffer = "",
    props = "",
    index = 0;
  function flush() {
    if (!buffer) return;
    const content = buffer
      .split(/([\t\n])/)
      .map((chunk) =>
        chunk === "\t"
          ? tag("tab")
          : chunk === "\n"
            ? tag("br")
            : chunk
              ? tag("t", ' xml:space="preserve"', escape(chunk))
              : "",
      )
      .join("");
    output += tag("r", "", props + content);
    buffer = "";
  }
  let last: Letter | undefined;
  let marksForRun: WordMark[] | undefined;
  for (const node of nodes) {
    if (node.type !== "text") {
      flush();
      output += node.type === "hardBreak" ? tag("r", "", tag("br")) : keep(node);
      continue;
    }
    for (const ch of node.text!) {
      const original = letter(index++);
      if (buffer && last?.style === original?.style && marksForRun === node.marks) {
        buffer += ch;
        continue;
      }
      last = original;
      marksForRun = node.marks;
      const newProps = runProps(
        original?.style,
        original?.marks ?? source?.format?.effective() ?? [],
        node.marks ?? [],
      );
      if (props !== newProps) {
        flush();
        props = newProps;
      }
      buffer += ch;
    }
  }
  flush();
  return output;
}
function sanitize(doc: WordDoc) {
  if (doc?.type !== "doc" || !Array.isArray(doc.content)) invalid();
  let count = 0,
    paragraphs = 0;
  function visit(list: WordNode[], depth: number): WordNode[] {
    if (depth > 200) large();
    const result: WordNode[] = [];
    for (const node of list) {
      if (++count > 300000) large();
      if (!node || typeof node.type !== "string") invalid();
      const { type, attrs } = node;
      if (type === "text") {
        if (
          typeof node.text !== "string" ||
          (node.marks !== undefined && !Array.isArray(node.marks))
        )
          invalid();
        const text = clean(node.text).replace(/\r\n?/g, "\n");
        if (text.includes("\n")) {
          for (const [index, part] of text.split("\n").entries()) {
            if (index) result.push({ type: "hardBreak" });
            if (part)
              result.push({
                type,
                text: part,
                marks: markTypes
                  .filter((t) => node.marks?.some((m) => m?.type === t))
                  .map((type) => ({ type })),
              });
          }
          continue;
        }
        if (text)
          result.push({
            type,
            text,
            marks: markTypes
              .filter((t) => node.marks?.some((m) => m?.type === t))
              .map((type) => ({ type })),
          });
        continue;
      }
      if (type === "hardBreak") {
        result.push({ type });
        continue;
      }
      if (
        !["paragraph", "heading", "locked", "keep", "table", "tableRow", "tableCell"].includes(type)
      )
        continue;
      if ((type === "paragraph" || type === "heading") && ++paragraphs > 5000) large();
      if (node.content !== undefined && !Array.isArray(node.content)) invalid();
      if (attrs !== undefined && (!attrs || typeof attrs !== "object" || Array.isArray(attrs)))
        invalid();
      result.push({
        type,
        attrs: {
          src: attrs?.src,
          like: attrs?.like,
          num: attrs?.num,
          colspan: attrs?.colspan,
          rowspan: attrs?.rowspan,
        },
        content: visit(node.content ?? [], depth + 1),
      });
    }
    return result;
  }
  return visit(doc.content, 1);
}
function paired(xml: string) {
  const root = parse(new TextEncoder().encode(xml));
  const starts = new Set<string>(),
    ends = new Set<string>(),
    anchors: Xml[] = [];
  for (const node of walk(root)) {
    if (
      node.tag.uri !== W ||
      !["bookmarkStart", "bookmarkEnd", "commentRangeStart", "commentRangeEnd"].includes(
        node.tag.local,
      )
    )
      continue;
    const key = node.tag.local.replace(/Start|End/, "") + wa(node, "id");
    (node.tag.local.endsWith("Start") ? starts : ends).add(key);
    anchors.push(node);
  }
  let result = "",
    start = 0;
  for (const node of anchors) {
    const key = node.tag.local.replace(/Start|End/, "") + wa(node, "id");
    if (starts.has(key) && ends.has(key)) continue;
    result += xml.slice(start, node.start);
    start = node.end;
  }
  return result + xml.slice(start);
}
function tableError(): never {
  throw new OfficeError("表の列は変えられません");
}
function cellProps(node: Xml | undefined, span: number, merge: string | undefined) {
  const props = child(node, "tcPr");
  const current = child(props, "vMerge");
  if (
    Number(wa(child(props, "gridSpan"), "val") ?? 1) === span &&
    (current ? (wa(current, "val") ?? "continue") : undefined) === merge
  )
    return raw(props);
  return properties(
    props,
    "tcPr",
    cOrder,
    new Map([
      ["gridSpan", span > 1 ? val("gridSpan", String(span)) : ""],
      ["vMerge", merge ? val("vMerge", merge) : ""],
    ]),
  );
}
export function writeWord(
  files: Map<string, Uint8Array>,
  doc: WordDoc,
  originalFile: ReturnType<typeof readWord>,
) {
  const { root, body, path, sources, view, styles } = originalFile;
  const nodes = sanitize(doc);
  const used = new Set<Source>();
  const expected: WordNode[] = [];
  function lookup(id: unknown, type: string) {
    if (typeof id !== "number" || !Number.isSafeInteger(id)) return;
    const source = sources.get(id);
    if (!source) return;
    const actual = source.node.type;
    if (type === actual || (type === "paragraph" && actual === "heading")) return source;
    return undefined;
  }
  function take(n: WordNode, type = n.type) {
    const source = lookup(n.attrs?.src, type);
    if (!source || used.has(source)) return;
    used.add(source);
    return source;
  }
  function blocks(list: WordNode[], target: WordNode[], inCell = false) {
    const output: string[] = [];
    let previous: Source | undefined;
    let needsParagraph = inCell;
    for (const node of list) {
      if (node.type === "locked") {
        const src = take(node);
        if (src) {
          target.push(src.node);
          output.push(src.chunk!);
        }
        continue;
      }
      if (node.type === "table" && !inCell) {
        const src = take(node);
        if (!src) continue;
        const next: WordNode = { type: "table", content: [] };
        output.push(table(src, node, next));
        target.push(next);
        needsParagraph = true;
        continue;
      }
      if (node.type !== "paragraph" && node.type !== "heading") continue;
      const source = take(node, "paragraph");
      const like = source ?? lookup(node.attrs?.like, "paragraph");
      const remove = !!like?.format?.num && node.attrs?.num === null;
      const content: WordNode[] = [];
      const chunks = new Map<WordNode, string>();
      for (const item of node.content ?? []) {
        if (item.type === "text" || item.type === "hardBreak") content.push(item);
        if (item.type === "keep") {
          const src = take(item);
          if (src) {
            content.push(src.node);
            chunks.set(src.node, src.chunk!);
          }
        }
      }
      target.push({ type: node.type, content });
      needsParagraph = false;
      if (source && !remove && unchanged(source.node.content ?? [], content)) {
        output.push(raw(source.xml));
        previous = source;
        continue;
      }
      const props = paragraphProps(like ?? previous, !source, remove, !like);
      const anchors = source?.anchors ?? [];
      const first = anchors
        .filter((n) => n.tag.local.endsWith("Start"))
        .map(raw)
        .join("");
      const last = anchors
        .filter((n) => !n.tag.local.endsWith("Start"))
        .map((n) => (is(n, "commentReference") ? tag("r", "", raw(n)) : raw(n)))
        .join("");
      const runs = writeRuns(
        content,
        like ??
          (previous
            ? { ...previous, letters: [], format: styles.paragraph(child(previous.xml, "pPr")) }
            : undefined),
        !source,
        (n) => chunks.get(n)!,
      );
      const inner = props + first + runs + last;
      output.push(source ? wrap(source.xml, inner) : tag("p", "", inner));
      previous = like ?? previous;
    }
    if (needsParagraph) {
      output.push(tag("p"));
      target.push({ type: "paragraph", content: [] });
    }
    return output;
  }
  function table(source: Source, node: WordNode, target: WordNode) {
    const grid = source.grid!,
      width = grid[0]!.length;
    const rows = node.content?.filter((n) => n.type === "tableRow") ?? [];
    if (!rows.length) tableError();
    if (rows.length * width > 300000) large();
    const map = rows.map((row) => take(row));
    const original = children(source.xml, "tr");
    const pending = new Map<number, { until: number; span: number; cell: Xml }>();
    const result: string[] = [];
    let template: Xml | undefined;
    const actualCells = original.map((row) =>
      children(row, "tc").flatMap((cell) =>
        Array<Xml>(Number(wa(child(child(cell, "tcPr"), "gridSpan"), "val") ?? 1)).fill(cell),
      ),
    );
    for (const [i, row] of rows.entries()) {
      const rowSource = map[i];
      template = rowSource?.xml ?? template ?? map.slice(i + 1).find(Boolean)?.xml ?? original[0]!;
      const index = original.indexOf(template);
      const line = grid[index < 0 ? 0 : index]!;
      const cells = row.content?.filter((n) => n.type === "tableCell") ?? [];
      const output: string[] = [];
      const next: WordNode = { type: "tableRow", content: [] };
      target.content!.push(next);
      let col = 0,
        j = 0;
      while (col < width) {
        const continuing = pending.get(col);
        if (continuing && continuing.until > i) {
          const { span, cell } = continuing;
          const prior = rowSource && actualCells[index]?.[col];
          output.push(
            prior && line[col] === cell
              ? raw(prior)
              : wrap(cell, cellProps(cell, span, "continue") + tag("p")),
          );
          col += span;
          continue;
        }
        const item = cells[j++] ?? tableError();
        const span = item.attrs?.colspan ?? 1,
          height = item.attrs?.rowspan ?? 1;
        if (typeof span !== "number" || typeof height !== "number") tableError();
        if (
          !Number.isSafeInteger(span) ||
          !Number.isSafeInteger(height) ||
          span < 1 ||
          height < 1 ||
          col + span > width ||
          i + height > rows.length
        )
          tableError();
        for (let k = col + 1; k < col + span; k++)
          if ((pending.get(k)?.until ?? 0) > i) tableError();
        const ref = take(item);
        const cell = ref?.xml ?? line[col]!;
        const content: WordNode[] = [];
        const inner = blocks(item.content ?? [], content, true).join("");
        next.content!.push({
          type: "tableCell",
          attrs: { colspan: span, rowspan: height },
          content,
        });
        if (height > 1) pending.set(col, { until: i + height, span, cell });
        const props = cellProps(cell, span, height > 1 ? "restart" : undefined);
        const cellXml = wrap(cell, props + inner);
        const same =
          ref &&
          unchanged([ref.node], [item]) &&
          isDeepStrictEqual(compare(ref.node.content ?? []), compare(content));
        output.push(same ? raw(cell) : cellXml);
        col += span;
      }
      if (j !== cells.length) tableError();
      const oldCells = children(template, "tc");
      if (rowSource && oldCells.length === output.length)
        result.push(replace(template, new Map(oldCells.map((cell, i) => [cell, output[i]!]))));
      else result.push(wrap(template, raw(child(template, "trPr")) + output.join("")));
    }
    if (original.length === result.length)
      return replace(source.xml, new Map(original.map((row, i) => [row, result[i]!])));
    return wrap(
      source.xml,
      raw(child(source.xml, "tblPr")) + raw(child(source.xml, "tblGrid")) + result.join(""),
    );
  }
  const original = view.doc.content;
  if (unchanged(original, nodes)) return false;
  const xml = blocks(nodes, expected);
  if (
    xml.length === original.length &&
    xml.every(
      (s, i) =>
        s ===
        (sources.get(Number(original[i]?.attrs?.src))?.chunk ??
          raw(sources.get(Number(original[i]?.attrs?.src))?.xml)),
    )
  )
    return false;
  let i = 0;
  for (const node of original) {
    const source = lookup(node.attrs?.src, "paragraph");
    if (source && !used.has(source) && child(child(source.xml, "pPr"), "sectPr")) {
      xml.splice(i, 0, wrap(source.xml, raw(child(source.xml, "pPr"))));
      expected.splice(i, 0, { type: "paragraph", content: [] });
      i++;
    } else if (!source || used.has(source)) i++;
  }
  const finalSection = child(body, "sectPr");
  const direct = original.map((n) => sources.get(Number(n.attrs?.src))?.xml);
  const simple =
    xml.length === original.length &&
    direct.every((n, i) => n === body.children[i]) &&
    body.children.length === original.length + Number(!!finalSection);
  const content = xml.join("") + raw(finalSection);
  const changedBody = simple
    ? replace(body, new Map(direct.map((node, i) => [node!, xml[i]!])))
    : wrap(body, content);
  const updated = replace(root, new Map([[body, changedBody]]));
  if (updated === raw(root)) return false;
  save(files, path, root, paired(updated));
  const after = readWord(files);
  if (!isDeepStrictEqual(compare(expected), compare(after.view.doc.content)))
    throw new Error("Unexpected Word content");
  return true;
}
