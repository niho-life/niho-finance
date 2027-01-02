import { SaxesParser, type SaxesTagNS } from "saxes";
import { posix } from "node:path";
import { invalid, large, OfficeError } from "./errors";

export const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export const X = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
export const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const REL = "http://schemas.openxmlformats.org/package/2006/relationships";

export type Xml = {
  tag: SaxesTagNS;
  source: string;
  start: number;
  open: number;
  close: number;
  end: number;
  children: Xml[];
  text: string;
};
export function parse(bytes: Uint8Array) {
  const encoding =
    (bytes[0] === 255 && bytes[1] === 254) || (bytes[0] === 60 && bytes[1] === 0)
      ? "utf-16le"
      : (bytes[0] === 254 && bytes[1] === 255) || (bytes[0] === 0 && bytes[1] === 60)
        ? "utf-16be"
        : "utf-8";
  const source = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  const parser = new SaxesParser({ xmlns: true });
  const stack: Xml[] = [];
  let root: Xml | undefined;
  let start = 0;
  parser.on("doctype", invalid);
  parser.on("opentagstart", () => {
    start = source.lastIndexOf("<", parser.position - 1);
  });
  parser.on("opentag", (tag) => {
    if (stack.length >= 200) large();
    if (tag.uri.startsWith("http://purl.oclc.org/"))
      throw new OfficeError("この Word は編集できない形式です");
    const node: Xml = {
      tag,
      source,
      start,
      open: parser.position,
      close: 0,
      end: 0,
      children: [],
      text: "",
    };
    if (stack.length) stack.at(-1)!.children.push(node);
    else root = node;
    stack.push(node);
  });
  function text(value: string) {
    if (stack.length) stack.at(-1)!.text += value;
  }
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("closetag", (tag) => {
    const node = stack.pop()!;
    node.end = parser.position;
    node.close = tag.isSelfClosing ? node.open : source.lastIndexOf("<", node.end - 1);
  });
  parser.write(source).close();
  return root ?? invalid();
}
export function raw(node?: Xml) {
  return node ? node.source.slice(node.start, node.end) : "";
}
export function is(node: Xml | undefined, name: string, uri = W) {
  return node?.tag.uri === uri && node.tag.local === name;
}
export function children(node: Xml | undefined, name: string, uri = W) {
  return node?.children.filter((n) => is(n, name, uri)) ?? [];
}
export function child(node: Xml | undefined, name: string, uri = W) {
  return node?.children.find((n) => is(n, name, uri));
}
export function* walk(node: Xml): Generator<Xml> {
  yield node;
  for (const part of node.children) yield* walk(part);
}
export function attr(node: Xml | undefined, name: string, uri = "") {
  return (
    node && Object.values(node.tag.attributes).find((a) => a.local === name && a.uri === uri)?.value
  );
}
export function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\r", "&#13;");
}
export function prefix(node: Xml) {
  return node.tag.prefix ? node.tag.prefix + ":" : "";
}
export function opening(node: Xml) {
  return node.source.slice(node.start, node.open).replace(/\/\s*>$/, ">");
}
export function wrap(node: Xml, content: string, head = opening(node)) {
  return head + content + "</" + node.tag.name + ">";
}
export function replace(node: Xml, changes: Map<Xml, string>, head?: string, extra = "") {
  let content = "",
    start = node.open;
  for (const part of node.children) {
    content += node.source.slice(start, part.start) + (changes.get(part) ?? raw(part));
    start = part.end;
  }
  return wrap(node, content + node.source.slice(start, node.close) + extra, head);
}
export function setAttr(head: string, name: string, value: string | undefined) {
  const pattern = new RegExp("\\s" + name + "\\s*=\\s*(?:\"[^\"]*\"|'[^']*')", "u");
  const field = value === undefined ? "" : " " + name + '="' + escape(value) + '"';
  return pattern.test(head)
    ? head.replace(pattern, () => field)
    : head.replace(/(\/?>)$/, () => field + (head.endsWith("/>") ? "/>" : ">"));
}
export function save(files: Map<string, Uint8Array>, path: string, root: Xml, xml: string) {
  const source = root.source.slice(0, root.start) + xml + root.source.slice(root.end);
  files.set(
    path,
    new TextEncoder().encode(
      source.replace(/^(<\?xml[^>]*?encoding\s*=\s*["'])[^"']+/i, "$1UTF-8"),
    ),
  );
}
export function part(files: Map<string, Uint8Array>, path: string, uri: string, name: string) {
  const node = parse(files.get(path) ?? invalid());
  if (!is(node, name, uri)) invalid();
  return node;
}
export function relations(files: Map<string, Uint8Array>, path = "") {
  const rels = posix.join(posix.dirname(path), "_rels", posix.basename(path) + ".rels");
  const list = files.has(rels)
    ? children(part(files, rels, REL, "Relationships"), "Relationship", REL)
    : [];
  const items = list
    .filter((n) => attr(n, "TargetMode") !== "External")
    .map((n) => {
      const target = decodeURIComponent(attr(n, "Target") ?? invalid());
      const file = posix.resolve("/", posix.dirname(path), target).slice(1);
      return { id: attr(n, "Id"), type: attr(n, "Type"), file };
    });
  const find = (type: string, id?: string) =>
    items.find((r) => r.type === R + "/" + type && (id === undefined || r.id === id))?.file;
  return Object.assign(find, {
    all: (type: string) => items.filter((r) => r.type === R + "/" + type).map((r) => r.file),
  });
}
