import banks from "zengin-code";
import { z } from "zod";

type BankCode = { code: string; name: string; kana: string; hira: string; roma: string };

export function findBanks(query: string, bankCode?: string) {
  const term = z
    .string()
    .max(100)
    .parse(query)
    .trim()
    .normalize("NFKC")
    .toLocaleLowerCase()
    .slice(0, 60);
  const code = z
    .string()
    .regex(/^\d{4}$/)
    .optional()
    .parse(bankCode);
  const rows: BankCode[] = code ? Object.values(banks[code]?.branches ?? {}) : Object.values(banks);
  function matches(key: string) {
    return rows.flatMap((row) => {
      const values = [row.code, row.name, row.kana, row.hira, row.roma].map(
        (value) => value?.normalize("NFKC").toLowerCase() ?? "",
      );
      const rank = values.includes(key)
        ? 0
        : values.some((v) => v.startsWith(key))
          ? 1
          : values.some((v) => v.includes(key))
            ? 2
            : -1;
      return rank < 0 ? [] : [{ row, rank }];
    });
  }
  const direct = matches(term);
  const shorter = term
    .replace(/(銀行|支店|出張所|営業部)$/, "")
    .replace(/信用金庫$/, "信金")
    .replace(/信用組合$/, "信組")
    .replace(/労働金庫$/, "労金")
    .replace(/農業協同組合$/, "農協");
  const results = direct.length || !shorter || term === shorter ? direct : matches(shorter);
  return results
    .sort((a, b) => a.rank - b.rank)
    .map(({ row }) => row)
    .slice(0, 20)
    .map(({ code: rowCode, name }) => ({ code: rowCode, name }));
}
