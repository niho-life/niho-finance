import { describe, it, expect } from "vitest";
import { encodeCsv } from "@niho-finance/reports";
import { parseJournalFile, parseSourceTaxName, sha256Hex, suggestAccountMapping } from "../src";
import { yayoi, header, purchase, accounts, cash } from "./fixtures/journal/book";

describe("弥生形式", () => {
  it.each(["20270401", "2027/04/01", "2027/4/1", "R09/04/01", "R9/4/1"])("日付 %s", (day) => {
    const result = parseJournalFile(yayoi("2111", "現金", "100", "売上", "100", day, "中決"));
    expect(result.failures).toEqual([]);
    expect(result.entries[0]).toMatchObject({
      date: "2027-04-01",
      adjusting: true,
      firstRow: 1,
      lastRow: 1,
    });
  });
  it("Shift_JIS、複数行、空の側、決算", () => {
    const text = [
      yayoi("2110", "現金", "300", "売上", "100", "R9/4/1", "本決"),
      yayoi("2100", "", "0", "売上", "100", ""),
      yayoi("2101", "", "0", "売上", "100", ""),
    ].join("\r\n");
    const bytes = encodeCsv(text, "sjis");
    const result = parseJournalFile(bytes);
    expect(result.fileHash).toBe(sha256Hex(bytes));
    expect(result.failures).toEqual([]);
    expect(result.entries[0]).toMatchObject({
      firstRow: 1,
      lastRow: 3,
      adjusting: true,
      sourceNo: "1",
      debits: [{ account: "現金", amount: 300n }],
      credits: [{ row: 1 }, { row: 2 }, { row: 3 }],
    });
  });
  it("負の金額と税額を反対側に移す", () => {
    const result = parseJournalFile(
      yayoi("2000", "現金", "-1100", "売上", "-1100").replace(",-1100,0,", ",-1100,-100,"),
    );
    expect(result.entries[0]).toMatchObject({
      debits: [{ account: "売上", amount: 1100n }],
      credits: [{ account: "現金", amount: 1100n, taxAmount: 100n }],
    });
  });
  it.each([
    yayoi("2110"),
    yayoi("2100"),
    yayoi("2101"),
    yayoi("2110") + "\n" + yayoi(),
    yayoi().slice(0, -3),
    yayoi("2000", "", "1"),
    yayoi("2000", "現金", ""),
    yayoi("2000", "現金", "10"),
    yayoi("2000", "現金", "1.5"),
    yayoi("9999"),
  ])("不正な伝票 %s", (text) => {
    expect(parseJournalFile(text).failures[0]?.rowNumber).toBe(1);
  });
  it.each(['"', '"途中\n続き'])("閉じていない引用符の行番号 %s", (broken) => {
    expect(parseJournalFile(yayoi() + "\n" + broken).failures[0]?.rowNumber).toBe(2);
  });
  it("同じ内容を保持し、摘要の違いを識別する", () => {
    const text = [
      yayoi(),
      yayoi().replace("現金", " 現金　"),
      yayoi().replace("摘要", "別件"),
    ].join("\n");
    const { entries, fileHash } = parseJournalFile(text);
    expect(fileHash).toBe(sha256Hex(text));
    expect(entries.map((e) => e.occurrence)).toEqual([1, 2, 1]);
    expect(entries[0]?.fingerprint).toBe(entries[1]?.fingerprint);
    expect(entries[0]?.fingerprint).not.toBe(entries[2]?.fingerprint);
  });
});
describe("見出し", () => {
  it.each([
    header,
    header
      .replace("取引日", "発生日")
      .replace("伝票番号", "取引Ｎｏ.")
      .replace("借方消費税額", "借方税額"),
    header
      .replace("取引日", "日付")
      .replace("伝票番号", "仕訳番号")
      .replace("借方勘定科目", "借方 勘定科目"),
  ])("列の推定 %s", (head) => {
    const result = parseJournalFile(head + "\n" + purchase);
    expect(result.failures).toEqual([]);
    expect(result.entries[0]?.debits[0]?.taxAmount).toBe(99n);
    expect(result.guessedColumns.sourceNo).toBe(1);
  });
  it("離れた番号をまとめ、日付が違えば別の伝票にする", () => {
    const rows = [header, purchase, purchase.replace(",1,", ",2,"), purchase].join("\n");
    expect(parseJournalFile(rows).entries.map((e) => [e.firstRow, e.lastRow])).toEqual([
      [2, 4],
      [3, 3],
    ]);
    // Numbers that start again every month.
    const monthly = parseJournalFile(
      [header, purchase, purchase.replace("2026/4/1", "2026/5/1")].join("\n"),
    );
    expect(monthly.failures).toEqual([]);
    expect(monthly.entries.map((e) => [e.sourceNo, e.date])).toEqual([
      ["1", "2026-04-01"],
      ["1", "2026-05-01"],
    ]);
  });
  it("金額と税額の符号が違えば失敗", () => {
    const text = header + "\n" + purchase.replace(",99,", ",-99,");
    expect(parseJournalFile(text).failures).toMatchObject([
      { rowNumber: 2, reason: "金額と税額の符号が異なります" },
    ]);
  });
  it("不足の列と上書き", () => {
    const text = header.replace("取引日", "年月") + "\n" + purchase;
    expect(parseJournalFile(text).missingColumns).toEqual(["取引日"]);
    const result = parseJournalFile(text, { columns: { date: 0 } });
    expect(result.guessedColumns.date).toBeUndefined();
    expect(result.entries).toHaveLength(1);
  });
  it("番号なし、引用符、取引先、部門、補助科目", () => {
    const text =
      "日付,借方勘定科目,借方補助科目,借方取引先,借方部門,借方金額,貸方勘定科目,貸方金額,摘要,決算整理仕訳\n";
    const row = '2026/4/1,現金,小口,架空店,店舗,1,売上,1,"一,二",1';
    const result = parseJournalFile(text + row + "\n" + row);
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]).toMatchObject({
      description: "一,二",
      adjusting: true,
      debits: [{ partner: "架空店", subAccount: "小口", department: "店舗" }],
    });
  });
});
describe("税区分", () => {
  it.each([
    ["", "na"],
    ["対象外", "na"],
    ["非課売上", "sales_exempt"],
    ["非課税売上", "sales_exempt"],
    ["輸出売上", "sales_export"],
    ["輸出免税売上", "sales_export"],
    ["非課仕入", "purchase_exempt"],
    ["非課税仕入", "purchase_exempt"],
    ["不課税売上", "sales_out"],
    ["不課税仕入", "purchase_out"],
    ["課税売上10%", "sales_10"],
    ["課税売上8%（軽減）", "sales_8r"],
    ["課税売上8%(軽)", "sales_8r"],
    ["課税売上別10%", "sales_10", "separate"],
    ["課税売上外軽減8%", "sales_8r", "included"],
    ["課対仕入10%", "purchase_10"],
    ["課対仕入内10%適格", "purchase_10", "included"],
    ["課対仕入込軽減8%区分80%", "purchase_8r_ni", "included"],
    ["課対仕入別10%区分70%", "purchase_10_ni", "separate"],
    ["課対仕入10%区分50%", "purchase_10_ni"],
    ["課対仕入軽減8%区分30%", "purchase_8r_ni"],
    ["課対仕入（控除80%）10%", "purchase_10_ni"],
    ["課対仕入（控除80%）8%（軽減）", "purchase_8r_ni"],
    ["課税仕入内１０％", "purchase_10", "included"],
  ])("%s", (name, code, input = "unspecified") =>
    expect(parseSourceTaxName(name, "debit")).toEqual({ code, input }),
  );
  it.each([
    "課対仕入内10%控不",
    "課税売上一種10%",
    "課税売上六種10%",
    "輸入10%",
    "共通仕入10%",
    "非課対応仕入10%",
    "課対仕入5%",
    "課対仕入8%",
    "課税売上軽減10%",
    "課対仕入10%区分90%",
  ])("未対応 %s", (name) => expect(parseSourceTaxName(name, "credit")).toEqual({ unknown: name }));
});
it("科目の別名と補助科目の所属", () => {
  const names = [
    "給与手当",
    "給料",
    "接待交際費",
    "水道光熱費",
    "支払報酬",
    "工具器具及び備品",
    "繰越利益",
    "未知",
  ].map((account) => ({ account }));
  const matches = suggestAccountMapping(
    [...names, { account: " 現 金 ", subAccount: "小口" }, { account: "現金", subAccount: "別口" }],
    accounts,
    [
      { id: "a", name: "小口", accountId: cash },
      { id: "b", name: "別口", accountId: "other" },
    ],
  );
  expect(matches.map((m) => m.accountId)).toEqual([
    "5210",
    "5210",
    "5380",
    "5310",
    "5410",
    "1510",
    "3200",
    cash,
  ]);
  expect(matches.at(-1)?.subAccountId).toBe("a");
});
it("番号が同じ伝票の異なる行摘要を保持する", () => {
  const text = [header, purchase, purchase.replace("購入", "追加")].join("\n");
  const result = parseJournalFile(text);
  expect(result.entries[0]?.debits[1]?.description).toBe("追加");
  expect(result.entries[0]?.fingerprint).not.toBe(
    parseJournalFile(text.replace("追加", "購入")).entries[0]?.fingerprint,
  );
});
