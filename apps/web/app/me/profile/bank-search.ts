import banks from "zengin-code";
import { z } from "zod";

type BankCode = { code: string; name: string; kana: string; hira: string; roma: string };

export function findProfileBanks(query: string, bankCode?: string) {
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
  return rows
    .filter((row) =>
      [row.code, row.name, row.kana, row.hira, row.roma].some((value) =>
        value?.normalize("NFKC").toLocaleLowerCase().includes(term),
      ),
    )
    .slice(0, 20)
    .map(({ code: rowCode, name }) => ({ code: rowCode, name }));
}
