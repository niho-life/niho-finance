import { decodeCsvBytes, type CsvEncoding } from "@niho-finance/ledger";
import { zenginStatement } from "./formats/zengin-statement";
import { detectDelimiter, parseCsvTable } from "@niho-finance/ledger";

const widths: Record<string, number[]> = {
  "1": [1, 2, 1, 6, 6, 6, 4, 15, 3, 15, 3, 1, 10, 40, 1, 1, 14, 71],
  "2": [1, 8, 6, 6, 1, 2, 12, 12, 6, 6, 1, 7, 3, 10, 48, 15, 15, 20, 20, 1],
  "8": [1, 6, 13, 6, 13, 1, 14, 7, 139],
  "9": [1, 10, 5, 184],
};

function width(char: string): number {
  return /^[\u0020-\u007e\uff61-\uff9f]$/u.test(char) ? 1 : 2;
}

export function parseZenginFixed(text: string): string[][] | null {
  const end = text.trimEnd().endsWith("\x1a") ? text.lastIndexOf("\x1a") : text.length;
  const lines = text
    .slice(0, end)
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim());
  const first = lines[0];
  if (!first?.startsWith("103") || [...first].reduce((sum, char) => sum + width(char), 0) <= 100)
    return null;
  const table: string[][] = [];
  for (const line of lines) {
    const chars = [...line];
    let position = 0;
    while (position < chars.length) {
      const fields = widths[chars[position]!] ?? [1, 199];
      table.push(
        fields.map((size) => {
          let value = "";
          let remaining = size;
          while (remaining > 0 && position < chars.length) {
            const char = chars[position++]!;
            value += char;
            remaining -= width(char);
          }
          return value + " ".repeat(Math.max(0, remaining));
        }),
      );
    }
  }
  return table;
}

export function readStatementTable(bytes: Uint8Array): {
  table: string[][];
  encoding: CsvEncoding;
} {
  const { text, encoding } = decodeCsvBytes(bytes);
  return { table: parseZenginFixed(text) ?? parseCsvTable(text, detectDelimiter(text)), encoding };
}

export function zenginAccountTables(table: string[][]): string[][][] {
  if (!zenginStatement.detect(table)) return [table];
  let section = -1;
  const owners = table.map((row) => {
    const record = row[0]?.trim();
    if (record === "1") section++;
    return record === "9" ? null : section;
  });
  if (section <= 0) return [table];
  return Array.from({ length: section + 1 }, (_, index) =>
    table.map((row, i) => (owners[i] === null || owners[i] === index ? row : [])),
  );
}
