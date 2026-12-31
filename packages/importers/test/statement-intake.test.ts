import { expect, it } from "vitest";
import {
  parseStatement,
  readStatementTable,
  sha256Hex,
  statementSource,
  zenginAccountTables,
} from "../src";
import { ZENGIN_HEADER } from "./support/fixtures";

const format = "gmo_aozora_zengin";
const read = (text: string) => readStatementTable(new TextEncoder().encode(text)).table;
const data = "2,00001,081102,081102,1,12,500,0,,,,,,,,,,,";
const trailer = "8,1,500,0,0,1,1500";

it("reads the 18-column header and uses the account identity without leading zeroes", () => {
  const table = read(
    [ZENGIN_HEADER.replace("1234567", "0001234567"), data, trailer, "9"].join("\n"),
  );
  expect(table[0]).toHaveLength(18);
  expect(statementSource(table, format)).toEqual({
    key: "account:" + sha256Hex("9999|999|1|1234567"),
    accountLabel: "普通 ••••4567",
  });
  expect(parseStatement({ table, format })).toMatchObject({
    openingBalance: 1000n,
    closingBalance: 1500n,
    warnings: [],
    rows: [{ category: "他店券入金", balanceAfter: 1500n }],
  });
  expect(zenginAccountTables(table)[0]).toBe(table);
});

it.each(["", "12X34567"])("has no account identity for the account number %j", (number) => {
  const table = read([ZENGIN_HEADER.replace("1234567", number), data, trailer, "9"].join("\n"));
  expect(statementSource(table, format)).toBeNull();
});

it.each(["\r\n", "\n", "\r", ""])("reads fixed records with separator %j", (sep) => {
  const header =
    "10300812010811010811309999" +
    " ".repeat(15) +
    "999" +
    " ".repeat(15) +
    "00010001234567" +
    "架空口座" +
    " ".repeat(32) +
    "10" +
    "00000000001000" +
    " ".repeat(71);
  const row = "200000001081102081102113000000000500" + " ".repeat(164);
  const end = "800000100000000005000000000000000000000100000000001500";
  const table = read([header, row, end.padEnd(200), "9"].join(sep) + "\x1a\n\n");
  expect(table.map((r) => r.length)).toEqual([18, 20, 9, 4]);
  expect(table[0]?.[13]?.trim()).toBe("架空口座");
  expect(parseStatement({ table, format })).toMatchObject({
    rows: [{ category: "交換", balanceAfter: 1500n }],
    warnings: [],
  });
});

it("keeps a wide character in the field it starts in", () => {
  const table = read("103" + " ".repeat(23) + " ".repeat(14) + "口999" + " ".repeat(160));
  expect(table[0]?.[7]?.trim()).toBe("口");
  expect(table[0]?.[8]).toBe("999");
});

it("keeps original row numbers, the end record and blank balances in each section", () => {
  const header = ZENGIN_HEADER.replace("1000", " ");
  const table = read(
    [header, data, "8,1,500,0,0,1,", header, "2,broken", data, "8,1,500,0,0,1,", "9"].join("\n"),
  );
  const parts = zenginAccountTables(table);
  expect(parts).toHaveLength(2);
  expect(parts[0]?.[3]).toEqual([]);
  expect(parts[1]?.[0]).toEqual([]);
  for (const part of parts) {
    expect(part[7]).toEqual(["9"]);
    expect(parseStatement({ table: part, format })).toMatchObject({
      openingBalance: null,
      closingBalance: null,
      warnings: [],
      rows: [{ balanceAfter: null }],
    });
  }
  expect(parseStatement({ table: parts[1]!, format }).failures[0]?.rowNumber).toBe(5);
});

it("normalizes changing heading numbers and skips the preamble", () => {
  const source = (month: string) =>
    statementSource(
      read("案内\n利用日,利用店名・商品名,利用者,支払方法,利用金額," + month + "月支払金額"),
      "rakuten_card",
    );
  expect(source("11")).toEqual(source("１２"));
  expect(source("11")?.key).toBe(
    "layout:" +
      sha256Hex(
        "rakuten_card\n" +
          ["利用日", "利用店名・商品名", "利用者", "支払方法", "利用金額", "#月支払金額"].join(
            "\u001f",
          ),
      ),
  );
  expect(statementSource(read("日付,金額"), "generic", { headerRows: 0 })).toBeNull();
});
