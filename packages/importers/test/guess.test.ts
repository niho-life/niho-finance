import { describe, expect, it } from "vitest";
import {
  guessGenericColumns,
  guessGenericConfig,
  findUnmappedDirection,
  directionValuesOf,
} from "../src/csv/guess";
import { parseCsvTable, detectDelimiter } from "@niho-finance/ledger";
import { parseStatement } from "../src/csv/registry";
import type { GenericCsvConfig } from "../src/types";

const signed = { headerRows: 1, columns: { date: 0, description: 1, amount: 2 } };
const config = {
  ...signed,
  columns: { ...signed.columns, direction: 3 },
  directionValues: { deposit: ["入金", "1"], withdrawal: ["出金", "2"], ignore: ["合計"] },
};
const parse = (config: GenericCsvConfig, ...rows: string[]) =>
  parseStatement({
    format: "generic",
    config,
    table: parseCsvTable(["日付,摘要,金額,区分", ...rows].join("\n")),
  });

it("日付列を金額・残高と区別する", () => {
  for (const date of ["261102", "08/11/02", "26.11.02", "26-11-02"]) {
    expect(
      guessGenericConfig(parseCsvTable("金額,摘要,残高,記録\n261102,売上,261103," + date))?.columns,
    ).toEqual({ amount: 0, description: 1, balance: 2, date: 3 });
  }
  expect(guessGenericConfig(parseCsvTable("金額,摘要,残高\n261102,売上,261103"))).toBeNull();
  expect(
    guessGenericConfig(parseCsvTable("金額,摘要,番号,記録\n261102,売上,261103,2026/11/02"))?.columns
      .date,
  ).toBe(3);
});
it("末尾の集計行だけを除く", () => {
  const statement = parse(
    signed,
    ",合計,10",
    "261102,計,10",
    ",合 計,10",
    ",計,10",
    ",小計,10",
    ",総合計,10",
    ",総計,10",
  );
  expect(statement.rows).toHaveLength(1);
  expect(statement.failures.map((row) => row.rowNumber)).toEqual([2]);
});
describe("汎用の区分", () => {
  it("出金 3,000 円を負にし、負の出金はそのまま読む", () => {
    const statement = parse(
      config,
      "2026/1/1,a,3000,出金",
      "2026/1/2,b,-3000,２",
      "2026/1/3,c,100,入　金",
      "2026/1/4,d,200,1",
      "2026/1/5,,,合計",
    );
    expect(statement.rows.map((row) => row.amount)).toEqual([-3000n, -3000n, 100n, 200n]);
    expect(statement.ignoredCount).toBe(1);
    expect(statement.failures).toEqual([]);
  });
  it("区分の決まらない明細と、符号の合わない明細でファイルを止める", () => {
    const statement = parse(
      config,
      "2026/1/1,a,100,未知",
      "2026/1/2,b,200,",
      "2026/1/3,c,-10,入金",
    );
    expect(statement.failures.map((row) => row.reason)).toEqual([
      "区分「未知」が入金か出金か分かりません",
      "区分がありません",
      "区分と金額の符号が合いません",
    ]);
    expect(statement.directionError).toBe(
      "区分「未知」を入金・出金・取り込まない から選んでください",
    );
    expect(parse(config, "2026/1/2,b,200").directionError).toBe(
      "区分が空の行があります。2 行目を確かめてください",
    );
  });
  it("日付のない合計行は、区分が空でもファイルを止めない", () => {
    const statement = parse(config, "2026/1/1,a,3000,出金", "合計,,3000,");
    expect(statement.rows.map((row) => row.amount)).toEqual([-3000n]);
    expect(statement.failures).toEqual([]);
    expect(statement.directionError).toBeUndefined();
  });
  it.each([
    { ...config, columns: { ...config.columns, deposit: 4 } },
    { ...config, columns: { ...config.columns, withdrawal: 4 } },
    { ...config, invertSign: true },
    { ...config, directionValues: { ...config.directionValues, ignore: ["１"] } },
    { ...config, directionValues: { deposit: [], withdrawal: [], ignore: ["合計"] } },
    { ...signed, columns: { ...signed.columns, month: 3 } },
  ])("設定の矛盾を拒む", (invalid) => expect(() => parse(invalid)).toThrow(RangeError));
  it("年月日を組み立て、元号のない短い年と存在しない日付を拒む", () => {
    const result = parse(
      { ...signed, columns: { ...signed.columns, month: 3, day: 4 } },
      "2026,a,1,1,2",
      "R8,b,2,3,4",
      "令和元,c,3,5,1",
      "H31,d,4,4,30",
      "26,e,5,1,1",
      "2026,f,6,2,30",
    );
    expect(result.rows.map((row) => row.txnDate)).toEqual([
      "2019-04-30",
      "2019-05-01",
      "2026-03-04",
      "2026-01-02",
    ]);
    expect(result.failures.map((row) => row.rowNumber)).toEqual([6, 7]);
  });
  it("旧設定では符号付き金額を維持する", () => {
    expect(parse(signed, "2026/1/1,a,-3000,出金").rows[0]?.amount).toBe(-3000n);
  });
});

describe("見出しの推定", () => {
  it.each([
    [
      "取引日,内容,お支払金額,お預り金額,差引残高\n2026/1/1,a,100,,200\n2026/1/2,b,,200,400",
      { date: 0, description: 1, withdrawal: 2, deposit: 3, balance: 4 },
    ],
    [
      "利用日,利用店名,金額,依頼人\n2026/1/1,a,-20,b",
      { date: 0, description: 1, amount: 2, counterparty: 3 },
    ],
    ["ご利用日,ご利用先,ご利用金額\n2026/1/1,a,1100", { date: 0, description: 1, amount: 2 }],
    [
      "お取引日,取引内容,取引金額,入出金区分\n2026/1/1,a,3000,出金",
      { date: 0, description: 1, amount: 2, direction: 3 },
    ],
    ["年,月,日,摘要,金額\nR8,1,1,a,200", { date: 0, month: 1, day: 2, description: 3, amount: 4 }],
    ["案内\n対象\n注意\n勘定日,明細,金額\n2026/1/1,a,10", { date: 0, description: 1, amount: 2 }],
    [
      "年月日,摘要,金額,種別\n2026/1/1,a,3000,出\n2026/1/2,b,200,入",
      { date: 0, description: 1, amount: 2, direction: 3 },
    ],
    ["日付,摘要,入金,出金,金額\n2026/1/1,a,文字,文字,100", { date: 0, description: 1, amount: 4 }],
  ] as const)("列の対応を推定する", (csv, columns) => {
    expect(guessGenericConfig(parseCsvTable(csv))).toMatchObject({
      columns,
      headerRows: csv.startsWith("案内") ? 4 : 1,
    });
  });
  it("見出しのないファイルは推定しない", () =>
    expect(guessGenericConfig(parseCsvTable("2026/1/1,a,100"))).toBeNull());
  it("数字の区分には符号を割り当てない", () => {
    const guess = guessGenericConfig(parseCsvTable("日付,摘要,金額,入払区分\n2026/1/1,a,3000,2"));
    expect(guess?.columns.direction).toBe(3);
    expect(guess?.directionValues).toBeUndefined();
  });
  it("符号付きの金額があれば、区分の列を推定しない", () => {
    const guess = guessGenericConfig(
      parseCsvTable("日付,摘要,金額,取引区分\n2026/1/1,a,-3000,振込\n2026/1/2,b,100,利息"),
    );
    expect(guess?.columns.amount).toBe(2);
    expect(guess?.columns.direction).toBeUndefined();
  });
  it("10 種を超える区分は未分類の語を優先して表示する", () => {
    const table = Array.from({ length: 12 }, (_, index) => ["2026/1/1", String(index)]);
    const mapping = { headerRows: 0, columns: { date: 0, direction: 1 } };
    const first = directionValuesOf(table, mapping);
    expect(first).toHaveLength(10);
    expect(
      directionValuesOf(table, mapping, { deposit: first, withdrawal: [], ignore: [] }).slice(0, 2),
    ).toEqual(["10", "11"]);
  });
  it("区分の見落としを検出する", () => {
    const table = parseCsvTable("日付,摘要,金額,入出金\n2026/1/1,a,3000,出金\n2026/1/2,b,100,入金");
    expect(findUnmappedDirection(table, signed)).toEqual({ column: 3, values: ["出金", "入金"] });
    expect(findUnmappedDirection(table, { ...signed, ignoredDirectionColumns: [3] })).toBeNull();
    expect(
      findUnmappedDirection(table, {
        headerRows: 1,
        columns: { date: 0, description: 1, deposit: 2, withdrawal: 3 },
      }),
    ).toBeNull();
    expect(findUnmappedDirection([...table, ["2026/1/3", "c", "-1", "出金"]], signed)).toBeNull();
  });
});

describe("区分の見落としの再検査", () => {
  it("使わない列を決めても、残りの候補を検査する", () => {
    const table = parseCsvTable("日付,摘要,金額,取引区分,入出金区分\n2026/1/1,a,100,振込,出金");
    expect(findUnmappedDirection(table, signed)).toEqual({ column: 4, values: ["出金"] });
    const once = { ...signed, ignoredDirectionColumns: [4] };
    expect(findUnmappedDirection(table, once)?.column).toBe(3);
    expect(findUnmappedDirection(table, { ...once, ignoredDirectionColumns: [4, 3] })).toBeNull();
    const other = { ...signed, ignoredDirectionColumns: [3] };
    expect(findUnmappedDirection(table, other)?.column).toBe(4);
  });
  it("入金だけ・出金だけの指定も検査する", () => {
    const table = parseCsvTable("日付,摘要,金額,入出金区分\n2026/1/1,a,100,出金");
    for (const side of ["deposit", "withdrawal"]) {
      const columns = { date: 0, description: 1, [side]: 2 };
      expect(findUnmappedDirection(table, { headerRows: 1, columns })?.column).toBe(3);
    }
  });
  it("日付のない行の金額と区分は判定に使わない", () => {
    const table = parseCsvTable(
      "日付,摘要,金額,入出金区分\n2026/1/1,a,100,出金\n合計,,-100,未分類",
    );
    expect(findUnmappedDirection(table, signed)).toEqual({ column: 3, values: ["出金"] });
    expect(guessGenericConfig(table)?.directionValues).toEqual({
      deposit: [],
      withdrawal: ["出金"],
      ignore: [],
    });
  });
  it("末尾の列が欠けた明細でも、区分の誤りでファイルを止める", () => {
    const mapping = { ...config, columns: { ...config.columns, balance: 4 } };
    const read = (row: string) => parse(mapping, "2026/1/1,a,10,出金,90", row);
    expect(read("2026/1/2,b,20,未知").directionError).toContain("未知");
    expect(read("2026/1/3,c,-10,入金").directionError).toBe("区分と金額の符号が合いません");
    const short = read("2026/1/3,c,10,入金");
    expect(short.directionError).toBeUndefined();
    expect(short.failures[0]?.reason).toBe("列が足りません（5 列が要ります）");
  });
  it("片側が全行空欄でも、入金と出金の両方の列を対応に残す", () => {
    const first = guessGenericConfig(parseCsvTable("日付,摘要,出金,入金\n2026/1/1,a,100,"));
    expect(first?.columns).toEqual({ date: 0, description: 1, withdrawal: 2, deposit: 3 });
    const next = parseCsvTable("日付,摘要,出金,入金\n2026/2/1,b,,300\n2026/2/2,c,50,");
    expect(
      parseStatement({ format: "generic", config: first, table: next }).rows.map(
        (row) => row.amount,
      ),
    ).toEqual([300n, -50n]);
    const single = parseCsvTable("日付,摘要,金額,出金,入金\n2026/1/1,a,-100,,");
    expect(guessGenericConfig(single)?.columns.amount).toBe(2);
  });
  it("入出金額は区分ではなく金額の列とみなす", () => {
    const guess = guessGenericConfig(parseCsvTable("日付,摘要,入出金額\n2026/1/1,a,-100"));
    expect(guess?.columns).toEqual({ date: 0, description: 1, amount: 2 });
  });
  it("番号の列を日付と取り違えず、決まらないときは日付を選んでもらう", () => {
    const row = "20260101,260302,振込,100";
    expect(
      guessGenericConfig(parseCsvTable(`取引番号,処理日,摘要,金額\n${row}`))?.columns.date,
    ).toBe(1);
    const unclear = parseCsvTable(`受付,起算,摘要,金額\n${row}`);
    expect(guessGenericColumns(unclear)?.columns).toEqual({ description: 2, amount: 3 });
    expect(guessGenericConfig(unclear)).toBeNull();
    const separated = parseCsvTable("受付,起算,摘要,金額\n20260101,26/03/02,振込,100");
    expect(guessGenericConfig(separated)?.columns.date).toBe(1);
  });
  it("末尾の合計行があっても、出金と入金の列を両方使う", () => {
    const table = parseCsvTable(
      "日付,出金,入金,摘要\n2026/1/1,100,,a\n2026/1/2,,200,b\n,合計,200,",
    );
    expect(guessGenericConfig(table)?.columns).toMatchObject({ withdrawal: 1, deposit: 2 });
  });
  it("摘要に記号があっても、カンマ区切りの専用形式を読む", () => {
    const text = [
      "日付,内容,出金金額(円),入金金額(円),残高(円),メモ",
      "2026/1/1,a;b,100,,900",
      "2026/1/2,c;d,,100,1000,",
      "2026/1/3,e;f,50,,950,,",
    ].join("\n");
    expect(detectDelimiter(text)).toBe(",");
    const table = parseCsvTable(text, detectDelimiter(text));
    expect(
      parseStatement({ format: "docomo_smtb", config: null, table }).rows.map((row) => row.amount),
    ).toEqual([-100n, 100n, -50n]);
  });
});

it.each([
  ["a\tb\n1\t2", "\t"],
  ["a;b\n1;2", ";"],
  ['"a,b,c";x\n"1,2,3";y', ";"],
  ['"a;b"\n"1;2"', ","],
  ["a\nb", ","],
  ["a,b;c\n1,2;3", ","],
])("区切りを判定する", (text, delimiter) => {
  expect(detectDelimiter(text)).toBe(delimiter);
  expect(parseCsvTable(text, detectDelimiter(text))[0]).toHaveLength(
    (text.includes("a;b") && text.startsWith('"')) || text === "a\nb" ? 1 : 2,
  );
});
