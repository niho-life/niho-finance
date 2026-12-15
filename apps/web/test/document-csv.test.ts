import { readFileSync } from "node:fs";
import { parseDocumentCsv } from "@niho-finance/db";
import { describe, expect, it } from "vitest";

const fixture = (file: string) =>
  readFileSync(new URL(`./fixtures/document-csv/${file}`, import.meta.url));

describe("document CSV golden files", () => {
  it("reads identical UTF-8 and Shift_JIS rows with Japanese headers and quoted multiline notes", () => {
    const utf8 = parseDocumentCsv(fixture("three-documents.csv"));
    const shiftJis = parseDocumentCsv(fixture("three-documents.shift-jis.csv"));
    expect(utf8).toMatchObject({ encoding: "utf-8", lineCount: 4, errors: [] });
    expect(shiftJis).toEqual({ ...utf8, encoding: "shift_jis" });
    expect(utf8.rows.map((row) => row.まとめる番号)).toEqual(["1", "1", "2", "3"]);
    expect(utf8.rows[0]?.備考).toBe("最初の行\n二番目の行");
    expect(utf8.rows[2]?.数量).toBe("1.25");
  });

  it("reports a row of the wrong length and rejects an unterminated quote", () => {
    const csv = fixture("three-documents.csv").toString("utf8");
    expect(parseDocumentCsv(Buffer.from(csv + "4,架空取引先\n")).errors).toMatchObject([
      { row: 6 },
    ]);
    expect(() => parseDocumentCsv(Buffer.from(csv + '"'))).toThrow("引用符");
  });
});
