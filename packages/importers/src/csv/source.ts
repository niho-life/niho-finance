import { sha256Hex } from "../hash";
import type { CsvFormatKey, GenericCsvConfig } from "../types";
import { cellAt, headerKey } from "./cells";
import { docomoHeaderIndex } from "./formats/docomo-smtb";
import { rakutenHeaderIndex } from "./formats/rakuten-card";

const kinds: Record<string, string> = { "1": "普通", "2": "当座", "4": "貯蓄" };

export function statementSource(
  table: string[][],
  format: CsvFormatKey,
  config?: Pick<GenericCsvConfig, "headerRows"> | null,
): { key: string; accountLabel: string | null } | null {
  if (format === "gmo_aozora_zengin") {
    const header = table.find((row) => row[0]?.trim() === "1" && row[1]?.trim() === "03");
    if (!header) return null;
    const digits = (index: number) => /^\d+$/.exec(headerKey(cellAt(header, index)))?.[0] ?? "";
    const bank = digits(6);
    const branch = digits(8);
    const kind = digits(11);
    const account = digits(12).replace(/^0+/, "");
    if (!bank || !branch || !account) return null;
    const label = kinds[kind];
    return {
      key: "account:" + sha256Hex([bank, branch, kind, account].join("|")),
      accountLabel: (label ? label + " " : "") + "••••" + account.slice(-4),
    };
  }
  const index =
    format === "docomo_smtb"
      ? docomoHeaderIndex(table)
      : format === "rakuten_card"
        ? rakutenHeaderIndex(table)
        : (config?.headerRows ?? 0) - 1;
  const header = table[index];
  if (!header) return null;
  const layout = header.map(headerKey).join("\u001f").replace(/\d+/g, "#");
  return { key: "layout:" + sha256Hex(format + "\n" + layout), accountLabel: null };
}
