import { describe, expect, it } from "vitest";
import { convertSourceEntries, parseJournalFile, parseSourceTaxName } from "../src";
import { sourceDeductiblePercent, wholeTaxAmount } from "../src/journal/tax";
import { accounts, context, mapping } from "./fixtures/journal/book";

/** The 仕訳帳 columns of マネーフォワード クラウド会計. Every name and amount is made up. */
const side = (name: string) =>
  ["勘定科目", "補助科目", "部門", "取引先", "税区分", "インボイス", "金額(円)", "税額"].map(
    (column) => name + column,
  );
const header = [
  "取引No",
  "取引日",
  ...side("借方"),
  ...side("貸方"),
  "摘要",
  "仕訳メモ",
  "タグ",
  "MF仕訳タイプ",
  "決算整理仕訳",
  "作成日時",
];
const file = (rows: Record<string, string>[]) =>
  [header, ...rows.map((row) => header.map((name) => row[name] ?? ""))]
    .map((row) => row.map((cell) => `"${cell}"`).join(","))
    .join("\n");
const purchase = (more: Record<string, string> = {}) => ({
  取引No: "1",
  取引日: "2026/11/20",
  借方勘定科目: "消耗品費",
  借方税区分: "課税仕入 10%",
  "借方金額(円)": "2200",
  借方税額: "140",
  借方インボイス: "70%控除",
  貸方勘定科目: "現金",
  貸方税区分: "対象外",
  "貸方金額(円)": "2200",
  貸方税額: "0",
  摘要: "文具",
  ...more,
});
const convert = (
  rows: Record<string, string>[],
  method: "tax_inclusive" | "tax_exclusive" = "tax_inclusive",
) => convertSourceEntries(parseJournalFile(file(rows)).entries, mapping, context(method));
const input = accounts.find((account) => account.name === "仮払消費税")!.id;

describe("マネーフォワード形式", () => {
  it.each([
    ["70%控除", "課税仕入 10% 70%控除", "purchase_10_ni"],
    ["70％控除", "課税仕入 10% 70％控除", "purchase_10_ni"],
    ["控除なし", "課税仕入 10% 控除なし", "purchase_10_ni"],
    ["適格", "課税仕入 10%", "purchase_10"],
    ["", "課税仕入 10%", "purchase_10"],
  ])("インボイスの列「%s」", (invoice, taxName, code) => {
    const { entries, failures } = parseJournalFile(file([purchase({ 借方インボイス: invoice })]));
    expect(failures).toEqual([]);
    expect(entries[0]!.debits[0]!.taxName).toBe(taxName);
    expect(parseSourceTaxName(taxName, "debit")).toMatchObject({ code });
  });
  it("Plus の「インボイス経過措置」の列も読む", () => {
    const text = file([purchase()]).replaceAll("インボイス", "インボイス経過措置");
    expect(parseJournalFile(text).entries[0]!.debits[0]!.taxName).toBe("課税仕入 10% 70%控除");
  });
  it.each([
    ["課税仕入 (軽)8%", "purchase_8r"],
    ["課税売上 (軽)8%", "sales_8r"],
    ["課税仕入 (軽)8% 70%控除", "purchase_8r_ni"],
  ])("%s", (name, code) => expect(parseSourceTaxName(name, "debit")).toMatchObject({ code }));
  it.each(["課税売上 10% 70%控除", "課税仕入 (軽)10%", "課対仕入（控70）10% 70%控除"])(
    "未対応 %s",
    (name) => expect(parseSourceTaxName(name, "debit")).toEqual({ unknown: name }),
  );
  it.each([
    ["", false],
    ["0", false],
    ["1", true],
    ["決算整理", true],
  ])("決算整理仕訳の列「%s」", (value, adjusting) =>
    expect(parseJournalFile(file([purchase({ 決算整理仕訳: value })])).entries).toMatchObject([
      { adjusting },
    ]),
  );
  it("控除できる額の税額を、満額で持つ", () => {
    expect(convert([purchase()]).entries[0]!.entry.lines[0]).toMatchObject({
      amount: 2200n,
      taxAmount: 200n,
    });
    expect(convert([purchase()], "tax_exclusive").entries[0]!.entry.lines).toMatchObject([
      { amount: 2060n, taxAmount: 200n },
      { amount: 140n, accountId: input },
      { amount: 2200n },
    ]);
  });
  it.each(["0", ""])("税額「%s」は、税込経理では補い、税抜経理では止める", (tax) => {
    const rows = [purchase({ 借方税額: tax })];
    const result = convert(rows);
    expect(result.filledTaxCount).toBe(1);
    expect(result.entries[0]!.entry.lines[0]!.taxAmount).toBe(200n);
    expect(convert(rows, "tax_exclusive").failures).toMatchObject([
      { reason: "税込の行に税額がありません" },
    ]);
  });
  it("税額が出ない少額の行は、税額が無くても税抜経理で読む", () => {
    const small = { "借方金額(円)": "9", "貸方金額(円)": "9", 借方税額: "0" };
    const result = convert([purchase(small)], "tax_exclusive");
    expect(result.failures).toEqual([]);
    expect(result.entries[0]!.entry.lines).toMatchObject([{ amount: 9n, taxAmount: 0n }, {}]);
  });
});

describe("経過措置の税額", () => {
  it.each([
    // [written, whole, percent, kept]
    [140n, 200n, 70, 200n],
    [200n, 200n, 70, 200n],
    [99n, 99n, 80, 99n],
    [28n, 40n, 70, 40n],
    [2n, 3n, 80, 3n],
    [3n, 3n, 80, 3n],
    [0n, 1n, 70, 1n],
    [99n, 100n, 100, 99n],
    [0n, 200n, 0, 200n],
    [200n, 200n, 0, 200n],
  ])("%s 円（満額 %s 円、控除 %s%%）", (written, expected, percent, kept) =>
    expect(wholeTaxAmount(written, expected, percent)).toBe(kept),
  );
  it.each([80, 70, 50, 30])("控除できる額の端数が違っても、書かれた額に戻る（%s%%）", (percent) => {
    for (let expected = 20n; expected < 400n; expected += 7n) {
      const written = (expected * BigInt(percent)) / 100n + 1n;
      const whole = wholeTaxAmount(written, expected, percent);
      expect((whole * BigInt(percent)) / 100n).toBe(written);
    }
  });
  it("名前から控除割合を読む", () => {
    expect(
      ["課税仕入 10% 80%控除", "課税仕入 10% 控除なし", "課税仕入 10%"].map(
        sourceDeductiblePercent,
      ),
    ).toEqual([80, 0, null]);
  });
});
