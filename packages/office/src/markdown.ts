import type { DocNode } from "./docx";
import { tableCells } from "./table";

/** What starts a mark inside a line. The ones of the head of a line are in `head`. */
const inside = (s: string) => s.replace(/[\\`*_[\]<>~|]/g, "\\$&").replace(/&(?=#?\w+;)/g, "\\&");
const head = (s: string) =>
  s.replace(/^(\s*)([#+=-])/, "$1\\$2").replace(/^(\s*\d+)([.)])/, "$1\\$2");

/** `images` gives the file name of each picture in the folder `images`. */
export function createMarkdown(
  doc: { content: DocNode[] },
  images: ReadonlyMap<string, string> = new Map(),
): string {
  const inline = (nodes: DocNode[] = []) => nodes.map(text).join("");
  function text(node: DocNode): string {
    if (node.type === "hardBreak") return "  \n";
    if (node.type !== "text") return block(node);
    let value = inside(node.text ?? "");
    for (const mark of node.marks ?? []) {
      if (mark.type === "link") {
        const href = mark.attrs.href.replaceAll("<", "%3C").replaceAll(">", "%3E");
        value = `[${value}](<${href}>)`;
        continue;
      }
      const sign = mark.type === "bold" ? "**" : mark.type === "italic" ? "*" : "~~";
      // A mark next to a space is not read as one.
      value = value.replace(
        /^(\s*)(.*?)(\s*)$/s,
        (_, before: string, word: string, after: string) =>
          word ? before + sign + word + sign + after : value,
      );
    }
    return value;
  }
  function blocks(nodes: DocNode[] = []): string {
    return nodes
      .map((node, i) => {
        const before = nodes[i - 1];
        // A list under the text of an item stays close to it.
        const gap = !before ? "" : isList(node) && before.type === "paragraph" ? "\n" : "\n\n";
        return gap + block(node);
      })
      .join("");
  }
  function block(node: DocNode): string {
    const children = node.content ?? [];
    switch (node.type) {
      case "paragraph":
        return inline(children).split("\n").map(head).join("\n");
      case "heading":
        return "#".repeat(Number(node.attrs?.level ?? 1)) + " " + inline(children);
      case "horizontalRule":
        return "---";
      case "image": {
        const id = String(node.attrs?.id);
        const name = encodeURIComponent(images.get(id) ?? id);
        return `![${inside(String(node.attrs?.alt ?? ""))}](images/${name})`;
      }
      case "blockquote":
        return blocks(children).replace(/^/gm, "> ");
      case "bulletList":
      case "orderedList":
      case "taskList":
        return children
          .map((item, i) => {
            const number =
              node.type === "orderedList" ? `${Number(node.attrs?.start ?? 1) + i}. ` : "- ";
            const check = node.type === "taskList" ? (item.attrs?.checked ? "[x] " : "[ ] ") : "";
            return (
              number +
              check +
              blocks(item.content).replace(/\n(?=.)/g, "\n" + " ".repeat(number.length))
            );
          })
          .join("\n");
      case "table":
        return table(children);
      default:
        return blocks(children);
    }
  }
  /** Joined cells are kept as the first one and empty ones: a Markdown table has no spans. */
  function table(lines: DocNode[]): string {
    const { widths, rows } = tableCells(lines);
    const [head, ...rest] = rows.map((cells) => {
      const line = cells.flatMap(({ node, span, line }) => [
        line ? "" : (node.content ?? []).map(block).join("\n").replace(/ *\n/g, "<br>"),
        ...Array<string>(span - 1).fill(""),
      ]);
      return `| ${widths.map((_, x) => line[x] ?? "").join(" | ")} |`;
    });
    return [head, `|${" --- |".repeat(widths.length)}`, ...rest].join("\n");
  }
  return blocks(doc.content) + "\n";
}

const isList = ({ type }: DocNode) => ["bulletList", "orderedList", "taskList"].includes(type);
