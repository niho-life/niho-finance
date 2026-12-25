import { parse, type DefaultTreeAdapterTypes } from "parse5";

type Node = DefaultTreeAdapterTypes.Node;

/** Never shown as text, whatever they hold. */
const HIDDEN = new Set(["head", "script", "style", "template", "noscript", "svg", "title"]);
const BLOCKS = new Set(
  "address article aside blockquote center dd div dl dt fieldset footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table tbody tfoot thead tr ul".split(
    " ",
  ),
);
const AMOUNT = /(?:[¥￥$€£]|\b(?:JPY|USD|EUR|GBP)\b)\s*\d|\d\s*(?:円|(?:JPY|USD|EUR|GBP)\b)/iu;

/** One space between words, no invisible padding, at most one empty line. */
function tidy(text: string) {
  return text
    .replace(/\u00ad|\u034f|[\u200b-\u200f]|\u2060|\ufeff/gu, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/gu, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isHidden(node: DefaultTreeAdapterTypes.Element) {
  return (
    HIDDEN.has(node.tagName) ||
    node.attrs.some(
      ({ name, value }) =>
        name === "hidden" || (name === "style" && /(?:^|[;\s])display\s*:\s*none/i.test(value)),
    )
  );
}

/** The text a reader of the HTML mail sees: entities decoded, table cells and blocks kept apart. */
export function htmlToText(html: string) {
  const parts: string[] = [];
  // An explicit stack: the nesting depth of a received mail is not ours to trust.
  const stack: (Node | string)[] = [parse(html)];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (typeof node === "string") {
      parts.push(node);
    } else if (node.nodeName === "#text" && "value" in node) {
      parts.push(node.value.replace(/\s+/gu, " "));
    } else if (node.nodeName === "br") {
      parts.push("\n");
    } else if ("childNodes" in node) {
      if ("tagName" in node && isHidden(node)) continue;
      const edge = BLOCKS.has(node.nodeName) ? "\n" : /^t[dh]$/.test(node.nodeName) ? " " : "";
      if (edge) stack.push(edge);
      for (let index = node.childNodes.length - 1; index >= 0; index--)
        stack.push(node.childNodes[index]!);
      if (edge) stack.push(edge);
    }
  }
  return tidy(parts.join("")).replace(/\n{2,}/g, "\n");
}

/**
 * The text of a mail, shown to the owner and given to the reader. The plain part is used when it
 * says as much as the HTML; many receipts put only "see the HTML version" there.
 */
export function mailText({ text, html }: { text?: string; html?: string }) {
  const plain = tidy(text ?? "");
  if (!html || AMOUNT.test(plain)) return plain;
  const visible = htmlToText(html);
  return !plain || AMOUNT.test(visible) ? visible || plain : plain;
}
