import { decodeCsvBytes } from "@niho-finance/ledger";
import { detectDelimiter, parseCsvTable } from "@niho-finance/ledger";
import { sha256Hex } from "../hash";
import type { RowFailure } from "../types";

export function readFile(file: string | Uint8Array) {
  const failures: RowFailure[] = [];
  const text = typeof file === "string" ? file : decodeCsvBytes(file).text;
  const delimiter = detectDelimiter(text);
  let table: string[][] = [];
  try {
    table = parseCsvTable(text, delimiter, { rejectUnclosedQuote: true });
    const invalid = table.findIndex((row) => row.some((cell) => cell.includes("\uFFFD")));
    if (invalid >= 0)
      failures.push({ rowNumber: invalid + 1, reason: "文字コードを確認してください" });
  } catch {
    // Keep even an empty unterminated cell when counting records with the permissive reader.
    const rowNumber = parseCsvTable(text + "!", delimiter).length;
    failures.push({ rowNumber, reason: "引用符が閉じていません" });
  }
  return { table, failures, fileHash: sha256Hex(file) };
}
