import { FREEE_HEADER } from "@niho-finance/reports";
import { describe, expect, it } from "vitest";
import { convertSourceEntries, parseJournalFile, parseSourceTaxName } from "../src";
import { sourceDeductiblePercent, wholeTaxAmount } from "../src/journal/tax";
import { accounts, context, mapping } from "./fixtures/journal/book";
import { freeeJournal } from "./fixtures/journal/freee";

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
    ["課税売上 (軽)1%", "sales_1r"],
    ["課税仕入 1%", "purchase_1r"],
    ["課税仕入 1% 70%控除", "purchase_1r_ni"],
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
    // [written, whole by the amount, percent, whole]
    [140n, 200n, 70, 200n],
    [28n, 40n, 70, 40n],
    [2n, 3n, 80, 3n],
    [0n, 1n, 70, 1n],
    [0n, 200n, 70, 0n],
    [0n, 200n, 0, 200n],
  ])(
    "控除できる額 %s 円（満額 %s 円、控除 %s%%）を満額に戻す",
    (written, expected, percent, whole) =>
      expect(wholeTaxAmount(written, expected, percent)).toBe(whole),
  );
  it.each([80, 70, 50, 30])(
    "端数処理が違っても、控除できる額は書かれた額のまま（%s%%）",
    (percent) => {
      for (let expected = 0n; expected < 400n; expected += 7n) {
        const written = (expected * BigInt(percent)) / 100n + 1n;
        const whole = wholeTaxAmount(written, expected, percent);
        expect((whole * BigInt(percent)) / 100n).toBe(written);
      }
    },
  );
  it("名前から控除割合を読む", () => {
    expect(
      ["課税仕入 10% 80%控除", "課税仕入 10% 控除なし", "課税仕入 10%"].map(
        sourceDeductiblePercent,
      ),
    ).toEqual([80, 0, null]);
  });

  /** 見出し形式: [税区分, 金額, 税額, 仮払消費税 on its own row] of 2026-04-01 (80%). */
  const headed = (rows: [name: string, amount: number, tax: string, apart?: number][]) =>
    [
      "取引日,伝票番号,借方勘定科目,借方金額,借方税区分,借方税額,貸方勘定科目,貸方金額,摘要",
      ...rows.flatMap(([name, amount, tax, apart], i) => [
        `2026/4/1,${i + 1},消耗品費,${amount},${name},${tax},現金,${amount + (apart ?? 0)},購入`,
        ...(apart === undefined ? [] : [`2026/4/1,${i + 1},仮払消費税,${apart},対象外,,,0,`]),
      ]),
    ].join("\n");
  const taxes = (text: string, method: "tax_inclusive" | "tax_exclusive") => {
    const file = parseJournalFile(text);
    const result = convertSourceEntries(file.entries, mapping, context(method), file);
    expect([...file.failures, ...result.failures]).toEqual([]);
    return result.entries.map(({ entry }) => entry.lines[0]!.taxAmount);
  };
  const included = "課対仕入内10%区分80%";
  it("差の小さい行だけのファイルは、書かれた税額を満額とみなす", () => {
    for (const method of ["tax_inclusive", "tax_exclusive"] as const)
      expect(
        taxes(
          headed([
            [included, 55, "4"],
            [included, 66, "5"],
          ]),
          method,
        ),
      ).toEqual([4n, 5n]);
    expect(taxes(headed([["課対仕入別10%区分80%", 52, "4", 3]]), "tax_exclusive")).toEqual([4n]);
  });
  it("差の分かる行で、ファイル全体を満額か控除できる額かに決める", () => {
    const whole = headed([
      [included, 1100, "100"],
      [included, 55, "4"],
    ]);
    expect(taxes(whole, "tax_inclusive")).toEqual([100n, 4n]);
    const share = headed([
      [included, 1100, "80"],
      [included, 55, "4"],
    ]);
    expect(taxes(share, "tax_inclusive")).toEqual([100n, 5n]);
    expect(taxes(headed([["課対仕入別10%区分80%", 1020, "80", 80]]), "tax_exclusive")).toEqual([
      100n,
    ]);
  });
  it("freee のファイルは、少額でも控除できる額として読む", () => {
    const row = {
      取引日: "2026/11/20",
      借方勘定科目: "消耗品費",
      借方金額: "55",
      借方税区分: "課対仕入（控70）10%",
      借方税金額: "3",
      貸方勘定科目: "現金",
      貸方金額: "55",
    };
    expect(taxes(freeeJournal([row]), "tax_inclusive")).toEqual([5n]);
  });
  it("このアプリの freee 形式の書き出しを、少額でも同じ税額で読み直す", () => {
    const row: Partial<Record<(typeof FREEE_HEADER)[number], string>> = {
      "[表題行]": "[明細行]",
      日付: "2026/11/20",
      伝票番号: "1",
      借方勘定科目: "消耗品費",
      借方金額: "55",
      借方税区分: "課対仕入（控70）10%",
      借方税額: "3",
      貸方勘定科目: "現金",
      貸方金額: "55",
      貸方税区分: "対象外",
      貸方税額: "0",
      摘要: "文具",
    };
    const text = (rows: (typeof row)[]) =>
      [FREEE_HEADER, ...rows.map((cells) => FREEE_HEADER.map((name) => cells[name] ?? ""))]
        .map((cells) => cells.join(","))
        .join("\n");
    expect(taxes(text([row]), "tax_inclusive")).toEqual([5n]);
    // Until 2026-12 the export wrote the whole tax: a line that tells still decides.
    const large = { ...row, 伝票番号: "2", 借方金額: "2200", 借方税額: "200", 貸方金額: "2200" };
    expect(taxes(text([{ ...row, 借方税額: "5" }, large]), "tax_inclusive")).toEqual([5n, 200n]);
  });
});

it("ほかの見出し形式では、インボイスの列があっても税額0円と決算整理の読み方を変えない", () => {
  const text = [
    "取引日,借方勘定科目,借方金額,借方税区分,借方インボイス,借方税額,貸方勘定科目,貸方金額,摘要,決算整理仕訳",
    "2026/4/1,消耗品費,1100,課対仕入内10%,適格,0,現金,1100,購入,false",
  ].join("\n");
  const { entries } = parseJournalFile(text);
  expect(entries).toMatchObject([{ adjusting: false, debits: [{ taxAmount: 0n }] }]);
});
