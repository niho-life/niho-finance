import { describe, expect, it } from "vitest";
import { encodeCsv, FREEE_TAX_NAMES, freeeTaxName } from "@niho-finance/reports";
import {
  convertSourceEntries,
  parseJournalFile,
  parseSourceTaxName,
  parseTrialBalanceFile,
  reconcile,
} from "../src";
import { accounts, cash, context, mapping } from "./fixtures/journal/book";
import {
  freeeBalanceSheet,
  freeeBook,
  freeeIncomeStatement,
  freeeJournal,
  freeeNewCsvHeader,
} from "./fixtures/journal/freee";

const id = (name: string) => accounts.find((account) => account.name === name)!.id;
const both = {
  取引日: "2026/04/10",
  借方金額: "100",
  貸方金額: "100",
  借方税区分: "対象外",
  貸方税区分: "対象外",
};

describe("freee汎用形式", () => {
  const { entries, failures, lacksTransitionalTax } = parseJournalFile(freeeBook(false).journal);

  it("税額、決算整理、備考、品目、取引先を読む", () => {
    expect(failures).toEqual([]);
    expect(lacksTransitionalTax).toBe(false);
    expect(entries.map((entry) => entry.adjusting)).toEqual([false, false, false, true]);
    expect(entries[0]).toMatchObject({
      sourceNo: "1",
      description: "4月分の制作",
      debits: [{ account: "売掛金", subAccount: null, partner: "架空工房", taxAmount: 0n }],
      credits: [{ account: "売上高", description: "制作", taxAmount: 1000n }],
    });
  });
  it("仕訳番号が無ければ、仕訳IDでまとめる", () => {
    expect(entries[1]).toMatchObject({ sourceNo: null, firstRow: 3, lastRow: 4 });
    expect(entries[1]!.debits.map((line) => line.amount)).toEqual([2200n, 1080n]);
  });
  it("仕訳番号と、別の仕訳の仕訳IDが同じ値でも混ぜない", () => {
    const row = { ...both, 借方勘定科目: "現金", 貸方勘定科目: "売上高" };
    const text = freeeJournal([
      { ...row, 仕訳番号: "7", 仕訳ID: "1" },
      { ...row, 仕訳ID: "7" },
    ]);
    expect(parseJournalFile(text).entries).toHaveLength(2);
  });
  it("左右の備考が違えば、行に残す", () => {
    const { entries } = parseJournalFile(
      freeeJournal([
        {
          ...both,
          借方勘定科目: "現金",
          借方備考: "入金",
          貸方勘定科目: "売上高",
          貸方備考: "店頭",
          貸方品目: "雑貨",
          貸方メモ: "催事",
        },
      ]),
    );
    expect(entries[0]).toMatchObject({
      description: "入金",
      debits: [{ description: null }],
      credits: [{ description: "店頭 雑貨 催事" }],
    });
  });
  it.each(["複合", "諸口"])("行をつなぐだけの「%s」を外す", (name) => {
    const rows = [
      { ...both, 仕訳ID: "1", 借方勘定科目: "現金", 貸方勘定科目: name },
      { ...both, 仕訳ID: "1", 借方勘定科目: name, 貸方勘定科目: "売上高" },
    ];
    const { entries, failures } = parseJournalFile(freeeJournal(rows));
    expect(failures).toEqual([]);
    expect(entries).toMatchObject([
      { debits: [{ account: "現金" }], credits: [{ account: "売上高" }] },
    ]);
    // Alone it stands for something: the user says what.
    expect(parseJournalFile(freeeJournal(rows.slice(0, 1))).entries[0]?.credits).toMatchObject([
      { account: name },
    ]);
  });
  it.each<Record<string, string>>([
    { 借方税区分: "課対仕入10%", 借方税金額: "100" },
    { 借方取引先名: "架空商会" },
  ])("税や取引先のある「複合」は残す %j", (extra) => {
    const { entries } = parseJournalFile(
      freeeJournal([
        { ...both, 仕訳ID: "1", 借方勘定科目: "現金", 貸方勘定科目: "複合" },
        { ...both, 仕訳ID: "1", 借方勘定科目: "複合", 貸方勘定科目: "売上高", ...extra },
      ]),
    );
    expect(entries[0]!.debits.map((line) => line.account)).toEqual(["現金", "複合"]);
  });
  it("（新）CSV は、経過措置の税区分が1件も無いときだけ、区別できないとみなす", () => {
    const bytes = encodeCsv(
      freeeJournal([{ ...both, 借方勘定科目: "現金", 貸方勘定科目: "売上高" }], freeeNewCsvHeader),
      "sjis",
    );
    const result = parseJournalFile(bytes);
    expect(result.failures).toEqual([]);
    expect(result.entries).toHaveLength(1);
    expect(result.lacksTransitionalTax).toBe(true);
    const row = { ...both, 借方勘定科目: "消耗品費", 貸方勘定科目: "現金" };
    const text = freeeJournal(
      [{ ...row, 借方税区分: "課対仕入（控70）10%", 借方税金額: "6" }],
      freeeNewCsvHeader,
    );
    expect(parseJournalFile(text).lacksTransitionalTax).toBe(false);
    // A name nobody knows says nothing.
    const unknown = text.replace("課対仕入（控70）10%", "独自仕入（控70）10%");
    expect(parseJournalFile(unknown).lacksTransitionalTax).toBe(true);
  });
});

describe("税区分", () => {
  it.each([
    ["課税売上8%（軽）", "sales_8r"],
    ["課税売返10%", "sales_10"],
    ["課対仕返8%（軽）", "purchase_8r"],
    ["課対仕入（控80）10%", "purchase_10_ni"],
    ["課対仕入（控70）8%（軽）", "purchase_8r_ni"],
    ["課対仕入（控50）10%", "purchase_10_ni"],
    ["課対仕入（控30）8%（軽）", "purchase_8r_ni"],
    ["課税売上1%", "sales_1r"],
    ["課税売返1%（軽）", "sales_1r"],
    ["課対仕入1%", "purchase_1r"],
    ["課対仕返（軽）1%", "purchase_1r"],
    ["課対仕入（控70）1%", "purchase_1r_ni"],
    ["対外売上", "sales_out"],
    ["対外仕入", "purchase_out"],
    ["不課税", "na"],
  ])("%s", (name, code) =>
    expect(parseSourceTaxName(name, "debit")).toEqual({ code, input: "unspecified" }),
  );
  it.each([
    "課税売上8%",
    "課対仕入（控80）8%",
    "課税売上（控80）10%",
    "課対仕入（控80）10%区分80%",
    "課対仕入（控0）10%",
    "課税売上11%",
    "課税売上0.1%",
    "課税売上（控70）1%",
    "課対仕入（軽）1%（軽）",
    "共対仕入10%",
  ])("未対応 %s", (name) => expect(parseSourceTaxName(name, "debit")).toEqual({ unknown: name }));
  it("書き出した名前を、同じ区分で読む", () => {
    for (const [code, name] of Object.entries(FREEE_TAX_NAMES)) {
      const parsed = parseSourceTaxName(name, "debit");
      // 対象外 stands for three categories.
      expect(parsed).toMatchObject({ code: name === "対象外" ? "na" : code });
    }
    for (const date of ["2026-09-30", "2026-10-01", "2028-10-01", "2030-10-01"] as const)
      for (const code of ["purchase_10_ni", "purchase_8r_ni"]) {
        const exported = freeeTaxName(code, date);
        expect(parseSourceTaxName(exported.name ?? "", "debit")).toMatchObject({ code });
      }
  });
});

describe("試算表", () => {
  it("貸借対照表の列と合計行", () => {
    const { rows, failures } = parseTrialBalanceFile(freeeBook(true).balanceSheet);
    expect(failures).toEqual([]);
    expect(rows.filter((row) => !row.isTotal)).toMatchObject([
      { account: "現金", opening: 50000n, debit: 0n, credit: 4380n, closing: 45620n },
      { account: "売掛金" },
      { account: "仮払消費税" },
      { account: "仮受消費税" },
      { account: "資本金", opening: 50000n },
    ]);
  });
  it("損益計算書は期首が無くてよい", () => {
    const { rows, failures } = parseTrialBalanceFile(freeeBook(false).incomeStatement);
    expect(failures).toEqual([]);
    expect(rows.filter((row) => !row.isTotal).map((row) => [row.account, row.opening])).toEqual([
      ["売上高", 0n],
      ["消耗品費", 0n],
      ["会議費", 0n],
      ["通信費", 0n],
    ]);
  });
  it("見出しと組にならない「計」は科目として残す", () => {
    const { rows } = parseTrialBalanceFile(
      freeeBalanceSheet([
        ["有価証券"],
        ["有価証券 計", [0, 1, 1, 0]],
        ["有価証券 計", [0, 1, 0, 1]],
        ["体重"],
        ["体重計", [0, 1, 0, 1]],
      ]),
    );
    expect(rows.map((row) => row.isTotal)).toEqual([true, false, false]);
    // Only freee pairs them.
    const other = parseTrialBalanceFile("科目,期首,借方,貸方,期末\n体重,,,,\n体重 計,1,0,0,1");
    expect(other.rows.map((row) => row.isTotal)).toEqual([false]);
  });
  it.each([
    ["試算表：損益計算書_架空商店", 0],
    ["残高試算表（損益計算書）", 0],
    ["損益計算書", 0],
    ["試算表：貸借対照表_損益計算書サービス", 1],
    ["損益計算書サービス_貸借対照表", 1],
  ])("期首の無い表 %s", (title, failed) => {
    const text = `${title}\n科目,借方金額,貸方金額,期末残高\n現金,100,0,100`;
    expect(parseTrialBalanceFile(text).failures).toHaveLength(failed);
  });
  it("選んだ列の見出しが空でも、見出しの行を飛ばさない", () => {
    const text = "科目,期首残高,借方金額,貸方金額,\n売掛金,不明,不明,不明,不明\n現金,0,100,0,100";
    const { headerRow, failures, rows } = parseTrialBalanceFile(text, { columns: { closing: 4 } });
    expect(headerRow).toBe(1);
    expect(failures).toMatchObject([{ rowNumber: 2 }]);
    expect(rows).toMatchObject([{ account: "現金", closing: 100n }]);
  });
  it("貸借対照表に期首が無い、または期末が2つあるときは列を選ぶ", () => {
    const sheet = freeeBook(false).balanceSheet;
    const ask = "科目・期首・借方・貸方・期末の列を確認してください";
    expect(parseTrialBalanceFile(sheet.replace("2026年-期首", "前月")).failures).toMatchObject([
      { reason: ask },
    ]);
    const twice = freeeIncomeStatement([["売上高", [0, 0, 1, 1]]]).replace(
      "構成比",
      "2026年-03月31日",
    );
    expect(parseTrialBalanceFile(twice).failures).toMatchObject([{ reason: ask }]);
    // Chosen by hand, the row with the names is still the header.
    const columns = { account: 1, opening: 2, debit: 3, credit: 4, closing: 5 };
    const chosen = parseTrialBalanceFile(sheet.replace("2026年-期首", "前月"), { columns });
    expect(chosen.headerRow).toBe(2);
    expect(chosen.rows[0]).toMatchObject({ account: "現金", opening: 50000n });
  });
});

it.each([false, true])("仕訳と2つの試算表が一致する 税抜 %s", (apart) => {
  const book = freeeBook(apart);
  const ctx = context(apart ? "tax_exclusive" : "tax_inclusive");
  const names = {
    accounts: [...mapping.accounts, { account: "売上高", accountId: id("売上高") }],
    departments: mapping.departments,
  };
  const file = parseJournalFile(book.journal);
  const converted = convertSourceEntries(file.entries, names, ctx, file);
  expect(converted.failures).toEqual([]);
  expect(converted.filledTaxCount).toBe(0);
  // The book keeps the whole tax, of which 70% is credited.
  expect(converted.entries[1]!.entry.lines.map((line) => line.taxAmount)).toEqual(
    apart ? [200n, 0n, 80n, 0n, 0n] : [200n, 80n, 0n],
  );
  expect(converted.entries.map(({ entry }) => entry.description)).toEqual([
    "4月分の制作",
    "架空商会",
    "通信費 / 現金",
    "値引",
  ]);
  const tables = [book.balanceSheet, book.incomeStatement].map(
    (file) => parseTrialBalanceFile(file).rows,
  );
  const opening = [
    { accountId: cash, amount: 50000n },
    { accountId: id("資本金"), amount: 50000n },
  ];
  const result = reconcile(converted.entries, tables, opening, names, ctx.accounts);
  expect(result).toMatchObject({ matched: true, differences: [], unmapped: [] });
});
