import { numberLabels } from "@niho-finance/office/numbering";
import type { WordNumbering } from "@niho-finance/office/types";
import { Table, TableCell, TableRow } from "@tiptap/extension-table";
import { Slice, type Node as PmNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection, type Command } from "@tiptap/pm/state";
import { __pastedCells, deleteRow, goToNextCell, isInTable, selectedRect } from "@tiptap/pm/tables";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { Extension, Node } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";

/**
 * The parts of a Word file on the screen (40-library §10.1). `src` is the place of a part in the
 * file and `like` the paragraph whose look a new one takes: the server writes only what differs.
 */

/** What goes on the clipboard with a part. It is read back only into the same version of the file. */
const CLIP = "data-word";
const clipOf = (of: string, attrs: Record<string, unknown>) => JSON.stringify({ of, ...attrs });

function ownAttrs(element: HTMLElement, of: string): Record<string, unknown> | null {
  try {
    const { of: from, ...attrs } = JSON.parse(element.getAttribute(CLIP) ?? "") as Record<
      string,
      unknown
    >;
    return from === of ? attrs : null;
  } catch {
    return null;
  }
}

/** Kept in the document, and never read from a page that was copied elsewhere. */
const inside = (value: unknown = null) => ({
  default: value,
  rendered: false,
  parseHTML: () => null,
});
const LINE = {
  src: inside(),
  like: inside(),
  num: inside(),
  align: inside(),
  indent: inside(0),
};

function lineStyle({ attrs }: PmNode) {
  const rules = [
    attrs.align ? `text-align:${attrs.align}` : "",
    attrs.indent ? `padding-left:${Number(attrs.indent)}em` : "",
  ];
  return rules.filter(Boolean).join(";") || null;
}

interface Options {
  /** The version of the file. */
  of: string;
}
const addOptions = (): Options => ({ of: "" });

const WordParagraph = Node.create<Options>({
  name: "paragraph",
  priority: 1000,
  group: "block",
  content: "inline*",
  addOptions,
  addAttributes: () => LINE,
  parseHTML() {
    return [{ tag: "p", getAttrs: (element) => ownAttrs(element, this.options.of) }];
  },
  renderHTML({ node }) {
    return ["p", { [CLIP]: clipOf(this.options.of, node.attrs), style: lineStyle(node) }, 0];
  },
});

const WordHeading = Node.create<Options>({
  name: "heading",
  group: "block",
  content: "inline*",
  addOptions,
  addAttributes: () => ({ ...LINE, level: inside(1) }),
  // A heading of another page is a plain line here: this file may have no such heading.
  parseHTML() {
    return [1, 2, 3].map((level) => ({
      tag: `h${level}`,
      getAttrs: (element) => ownAttrs(element, this.options.of) ?? false,
    }));
  },
  renderHTML({ node }) {
    return [
      `h${node.attrs.level === 3 ? 3 : node.attrs.level === 2 ? 2 : 1}`,
      { [CLIP]: clipOf(this.options.of, node.attrs), style: lineStyle(node) },
      0,
    ];
  },
});

/** A picture, a field, a footnote …: one letter of the text, moved or removed as a whole. */
const WordKeep = Node.create<Options>({
  name: "keep",
  group: "inline",
  inline: true,
  atom: true,
  draggable: true,
  addOptions,
  addAttributes: () => ({ src: inside(), label: inside(""), text: inside("") }),
  parseHTML() {
    return [
      { tag: `span[${CLIP}]`, getAttrs: (element) => ownAttrs(element, this.options.of) ?? false },
    ];
  },
  renderHTML({ node }) {
    const { label, text } = node.attrs as { label: string; text: string };
    return [
      "span",
      {
        [CLIP]: clipOf(this.options.of, node.attrs),
        "data-label": label,
        class: text ? "word-keep" : "word-keep word-keep-bare",
        title: `${label}（ここでは中を直せません）`,
      },
      text,
    ];
  },
  renderText: ({ node }) => String(node.attrs.text),
});

/** A table of contents, a form field …: lines that stay as they are. */
const WordLocked = Node.create<Options>({
  name: "locked",
  group: "block",
  atom: true,
  draggable: true,
  addOptions,
  addAttributes: () => ({ src: inside(), label: inside(""), text: inside("") }),
  parseHTML() {
    return [
      { tag: `div[${CLIP}]`, getAttrs: (element) => ownAttrs(element, this.options.of) ?? false },
    ];
  },
  renderHTML({ node }) {
    const { label, text } = node.attrs as { label: string; text: string };
    return [
      "div",
      {
        [CLIP]: clipOf(this.options.of, node.attrs),
        "data-label": `${label}（ここでは直せません）`,
        class: "word-locked",
      },
      text,
    ];
  },
  renderText: ({ node }) => String(node.attrs.text),
});

/** Adds the place in the file to a part of a table. */
const placed = (of: string) => ({
  default: null,
  parseHTML: (element: HTMLElement) => ownAttrs(element, of)?.src ?? null,
  renderHTML: ({ src }: Record<string, unknown>) => ({ [CLIP]: clipOf(of, { src }) }),
});
const tableParts = (of: string) => [
  Table.extend({
    addAttributes() {
      return { ...this.parent?.(), src: placed(of) };
    },
    addKeyboardShortcuts() {
      const run = (command: Command) =>
        this.editor.commands.command(({ state, dispatch }) => command(state, dispatch));
      return {
        ...this.parent?.(),
        Tab: () => run(goToNextCell(1)) || run(addRowBelow),
      };
    },
  }).configure({ resizable: false, renderWrapper: true, cellMinWidth: 60 }),
  TableRow.extend({
    content: "tableCell*",
    addAttributes() {
      return { ...this.parent?.(), src: placed(of) };
    },
  }),
  TableCell.extend({
    addAttributes() {
      return { ...this.parent?.(), src: placed(of) };
    },
  }),
];

const newLine = (node: PmNode, patch: Record<string, unknown> = {}) => ({
  type: node.type,
  attrs: { ...node.attrs, src: null, ...patch },
});

/** The line that follows a heading looks like the text under this or another heading. */
function lineAfterHeading(doc: PmNode, heading: PmNode, after: number) {
  let found: PmNode | null = null;
  doc.nodesBetween(after, doc.content.size, (node) => {
    if (!found && node.type.name === "paragraph") found = node;
    return !found && !node.isTextblock;
  });
  if (!found)
    doc.nodesBetween(0, after, (node) => {
      if (node.type.name === "paragraph") found = node;
      return !node.isTextblock;
    });
  return newLine(found ?? heading);
}

/** Enter: the new line takes the look and the number of the one it came from. */
export const splitLine: Command = (state, dispatch) => {
  const { selection, tr } = state;
  if (selection instanceof NodeSelection && !selection.node.isInline) {
    const type = state.schema.nodes.paragraph!;
    if (dispatch) {
      tr.insert(selection.to, type.create());
      tr.setSelection(TextSelection.create(tr.doc, selection.to + 1));
      dispatch(tr.scrollIntoView());
    }
    return true;
  }
  if (!(selection instanceof NodeSelection)) tr.deleteSelection();
  const $at = tr.doc.resolve(tr.mapping.map(selection.to));
  const line = $at.parent;
  if (!line.isTextblock) return false;
  if (!dispatch) return true;
  if (!line.content.size && line.attrs.num) {
    dispatch(tr.setNodeMarkup($at.before(), undefined, { ...line.attrs, num: null }));
    return true;
  }
  const marks = state.storedMarks ?? $at.marks();
  const { type, attrs } = newLine(line);
  if ($at.parentOffset === 0 && line.content.size) {
    // The words stay in the line of the file, and an empty one comes above it.
    tr.insert($at.before(), type.create(attrs));
  } else {
    const ends = $at.parentOffset === line.content.size;
    const next =
      ends && type.name === "heading"
        ? lineAfterHeading(tr.doc, line, $at.after())
        : { type, attrs };
    tr.split($at.pos, 1, [next]);
    tr.ensureMarks(marks);
  }
  dispatch(tr.scrollIntoView());
  return true;
};

/** Backspace at the head of a numbered line takes the number off first. */
const removeNumber: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset || !$from.parent.attrs.num) return false;
  dispatch?.(
    state.tr.setNodeMarkup($from.before(), undefined, { ...$from.parent.attrs, num: null }),
  );
  return true;
};

const firstLine = (cell: PmNode) => {
  let found: PmNode | null = null;
  cell.descendants((node) => {
    if (!found && node.isTextblock) found = node;
    return !found;
  });
  return found as PmNode | null;
};

interface Spans {
  colspan: number;
  rowspan: number;
  colwidth: number[] | null;
}

/** A row like the one the caret is in, under it. */
export const addRowBelow: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  if (!dispatch) return true;
  const { map, table, tableStart, bottom } = selectedRect(state);
  const { tr } = state;
  const cells: PmNode[] = [];
  for (let column = 0; column < map.width;) {
    const place = map.map[(bottom - 1) * map.width + column] ?? 0;
    const cell = table.nodeAt(place)!;
    const { colspan, rowspan, colwidth } = cell.attrs as Spans;
    if (bottom < map.height && map.map[bottom * map.width + column] === place)
      tr.setNodeMarkup(tableStart + place, undefined, { ...cell.attrs, rowspan: rowspan + 1 });
    else {
      const line = firstLine(cell);
      const { type, attrs } = line
        ? newLine(line)
        : { type: state.schema.nodes.paragraph!, attrs: null };
      cells.push(cell.type.create({ colspan, colwidth }, type.create(attrs)));
    }
    column += colspan;
  }
  let at = tableStart;
  for (let row = 0; row < bottom; row += 1) at += table.child(row).nodeSize;
  tr.insert(at, state.schema.nodes.tableRow!.create(null, cells));
  tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1)));
  dispatch(tr.scrollIntoView());
  return true;
};

export const removeRow: Command = (state, dispatch) => deleteRow(state, dispatch);

/** Copied cells go into the cells that are there: a table of a file never gets wider. */
export function pasteIntoCells(slice: Slice): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const copied = slice.size ? __pastedCells(slice) : null;
    if (!copied) return false;
    const { map, table, tableStart, top, left } = selectedRect(state);
    const { tr } = state;
    const only = copied.width * copied.height === 1 ? copied.rows[0]?.firstChild : null;
    if (only && state.selection instanceof TextSelection) {
      // One cell is its text, at the caret.
      dispatch?.(tr.replaceSelection(new Slice(only.content, 1, 1)).scrollIntoView());
      return true;
    }
    const targets = new Map<number, PmNode>();
    copied.rows.forEach((row, down) => {
      let right = 0;
      row.forEach((cell) => {
        const place = map.map[(top + down) * map.width + left + right];
        if (top + down < map.height && left + right < map.width && place !== undefined)
          targets.set(place, cell);
        right += Number(cell.attrs.colspan);
      });
    });
    // From the last one, so that the places before it do not move.
    for (const [place, cell] of [...targets].sort((a, b) => b[0] - a[0])) {
      const old = table.nodeAt(place)!;
      const line = firstLine(old);
      const type = line?.type ?? state.schema.nodes.paragraph!;
      const lines: PmNode[] = [];
      cell.descendants((node) => {
        if (!node.isTextblock) return true;
        const first = lines.length ? null : line?.attrs;
        lines.push(type.create(first ?? { ...line?.attrs, src: null }, node.content));
        return false;
      });
      const from = tableStart + place + 1;
      tr.replaceWith(
        from,
        from + old.content.size,
        lines.length ? lines : [type.create(line?.attrs)],
      );
    }
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

/** The text of a table that cannot be a table here: a tab between the cells. */
function rowsAsText(table: PmNode) {
  const rows: string[] = [];
  table.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => cells.push(cell.textBetween(0, cell.content.size, " ", leafText)));
    rows.push(cells.join("\t"));
  });
  return rows;
}
const leafText = (node: PmNode) => String(node.attrs.text ?? "");

/**
 * What was pasted becomes what the file can hold: each part of the file is there once, and tables,
 * pictures and headings of other places are text.
 */
const settle = new Plugin({
  appendTransaction(transactions, _old, state) {
    if (!transactions.some((transaction) => transaction.docChanged)) return null;
    const { paragraph } = state.schema.nodes;
    const seen = new Set<string>();
    /** True for the second copy of a part. */
    const again = ({ type, attrs }: PmNode) => {
      if (attrs.src === null) return false;
      const key = `${type.name === "heading" ? "paragraph" : type.name} ${attrs.src}`;
      if (seen.has(key)) return true;
      seen.add(key);
      return false;
    };
    const changes: { from: number; to: number; nodes: PmNode[] | Record<string, unknown> }[] = [];
    const asLines = (from: number, node: PmNode, lines: readonly string[]) =>
      changes.push({
        from,
        to: from + node.nodeSize,
        nodes: lines.map((text) => paragraph!.create(null, text ? state.schema.text(text) : null)),
      });
    let above: PmNode | null = null;
    state.doc.descendants((node, from) => {
      const copy = "src" in node.attrs && again(node);
      switch (node.type.name) {
        case "table":
          if (node.attrs.src !== null && !copy) return true;
          asLines(from, node, rowsAsText(node));
          return false;
        case "locked":
          if (copy) asLines(from, node, leafText(node).split("\n"));
          return false;
        case "keep": {
          const text = leafText(node);
          if (copy)
            changes.push({
              from,
              to: from + node.nodeSize,
              nodes: text ? [state.schema.text(text, node.marks)] : [],
            });
          return false;
        }
        case "paragraph":
          if (node.attrs.like !== null) above = node;
          else if (above) {
            // A pasted line looks like the text above it, without its number.
            const { like, align, indent } = above.attrs;
            changes.push({
              from,
              to: from,
              nodes: { ...node.attrs, src: null, like, align, indent },
            });
            return true;
          }
      }
      if (copy) changes.push({ from, to: from, nodes: { ...node.attrs, src: null } });
      return true;
    });
    if (!changes.length) return null;
    const { tr } = state;
    for (const { from, to, nodes } of changes.reverse()) {
      if (!Array.isArray(nodes)) tr.setNodeMarkup(from, undefined, nodes);
      else if (nodes.length) tr.replaceWith(from, to, nodes);
      else tr.delete(from, to);
    }
    return tr;
  },
});

const NUMBERS = new PluginKey<DecorationSet>("word-numbers");

interface Numbered {
  id: string;
  level: number;
}

/** The numbers Word makes, such as 第1条: drawn beside the line, and never part of its text. */
function drawNumbers(doc: PmNode, numbering: WordNumbering) {
  const lines: { from: number; to: number; num: Numbered | null }[] = [];
  doc.descendants((node, from) => {
    if (!node.isTextblock) return true;
    lines.push({ from, to: from + node.nodeSize, num: node.attrs.num as Numbered | null });
    return false;
  });
  const labels = numberLabels(
    lines.map((line) => line.num),
    numbering,
  );
  return DecorationSet.create(
    doc,
    lines.flatMap(({ from, to }, index) =>
      labels[index] ? [Decoration.node(from, to, { "data-num": labels[index] })] : [],
    ),
  );
}

function numbers(numbering: WordNumbering) {
  return new Plugin<DecorationSet>({
    key: NUMBERS,
    state: {
      init: (_config, state) => drawNumbers(state.doc, numbering),
      apply: (transaction, drawn) =>
        transaction.docChanged ? drawNumbers(transaction.doc, numbering) : drawn,
    },
    props: { decorations: (state) => NUMBERS.getState(state) },
  });
}

export function wordExtensions(versionId: string, numbering: WordNumbering) {
  return [
    StarterKit.configure({
      paragraph: false,
      heading: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      listKeymap: false,
      blockquote: false,
      horizontalRule: false,
      code: false,
      codeBlock: false,
      link: false,
      trailingNode: false,
      dropcursor: { color: "var(--primary)", width: 2 },
    }),
    ...[WordParagraph, WordHeading, WordKeep, WordLocked].map((part) =>
      part.configure({ of: versionId }),
    ),
    ...tableParts(versionId),
    Extension.create({
      name: "wordFile",
      priority: 1100,
      addKeyboardShortcuts() {
        const run = (command: Command) => () =>
          this.editor.commands.command(({ state, dispatch }) => command(state, dispatch));
        return { Enter: run(splitLine), Backspace: run(removeNumber) };
      },
      addProseMirrorPlugins: () => [settle, numbers(numbering)],
    }),
  ];
}
