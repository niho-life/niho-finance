import type { DocNode } from "./docx";

export type TableCell = {
  node: DocNode;
  /** The columns it takes. */
  span: number;
  /** 0 where it starts; the lines under it that it also takes count up to `down` - 1. */
  line: number;
  down: number;
};

/**
 * The cells of each line from left to right: one that takes more lines is in all of them.
 * `sized` is false for a table that is as wide as the page.
 */
export function tableCells(lines: readonly DocNode[]) {
  const widths: number[] = [];
  let sized = false;
  const grid: TableCell[][] = lines.map(() => []);
  for (const [y, { content }] of lines.entries()) {
    let x = 0;
    for (const node of content ?? []) {
      while (grid[y]![x]) x++;
      const { colspan, rowspan, colwidth } = node.attrs ?? {};
      const span = Number(colspan ?? 1);
      const down = Math.min(Number(rowspan ?? 1), lines.length - y);
      for (let line = 0; line < down; line++) {
        const cell = { node, span, line, down };
        for (let k = x; k < x + span; k++) grid[y + line]![k] = cell;
      }
      for (let k = 0; k < span; k++) {
        const width = Array.isArray(colwidth) && colwidth[k];
        widths[x + k] ??= width || 100;
        sized ||= !!width;
      }
      x += span;
    }
  }
  return { widths, sized, rows: grid.map((row) => row.filter((cell, x) => cell !== row[x - 1])) };
}
