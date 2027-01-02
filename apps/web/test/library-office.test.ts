// Requires features: library
import type { ExcelSheet } from "@niho-finance/office/types";
import { describe, expect, it } from "vitest";
import {
  columnLetters,
  csvEdit,
  csvGrid,
  csvLook,
  excelCells,
  excelGrid,
  excelLook,
} from "@/lib/library/office";
import { insertColumn, insertRows, pasteCells, setCells } from "@/lib/library/sheet";

const limits = { rows: 20_000, columns: 300 };
const sheet: ExcelSheet = {
  id: "s1",
  name: "見積",
  locked: false,
  widths: [120, 0, 80],
  rows: 3,
  rowsWithCells: {
    0: { 0: { value: "品目" }, 2: { value: "金額", align: "center" } },
    1: { 0: { value: "保守" }, 2: { value: "50000", shown: "50,000", align: "right" } },
    2: { 2: { value: "50000", shown: "50,000", align: "right", formula: true } },
  },
};

describe("Excel の列の名前", () => {
  it("Z の次は AA", () => {
    expect([0, 25, 26, 51, 52, 701, 702].map(columnLetters)).toEqual([
      "A",
      "Z",
      "AA",
      "AZ",
      "BA",
      "ZZ",
      "AAA",
    ]);
  });
});

describe("Excel のシート", () => {
  it("隠した列は出さず、列の名前はファイルのまま", () => {
    expect(excelGrid(sheet).columns.map(({ id, name }) => [id, name])).toEqual([
      ["0", "A"],
      ["2", "C"],
    ]);
  });

  it("狭い列も、数が切れない幅にする", () => {
    const narrow: ExcelSheet = {
      ...sheet,
      widths: [64, 64],
      rowsWithCells: {
        0: {
          0: { value: "長い文字は切れてもよい" },
          1: { value: "1234567890", shown: "1,234,567,890", align: "right" },
        },
      },
    };
    const [text, number] = excelGrid(narrow).columns.map(({ width }) => width);
    expect(text).toBe(88);
    expect(number).toBeGreaterThanOrEqual(13 * 9 + 20);
  });

  it("直した値だけを、ファイルの場所で送る", () => {
    const before = excelGrid(sheet);
    const now = setCells(before, [
      { row: "1", column: "2", value: "60000" },
      { row: "0", column: "0", value: "" },
      { row: "2", column: "0", value: "合計" },
    ]);
    expect(excelCells("s1", before, now)).toEqual([
      { sheet: "s1", row: 0, column: 0, value: "" },
      { sheet: "s1", row: 1, column: 2, value: "60000" },
      { sheet: "s1", row: 2, column: 0, value: "合計" },
    ]);
  });

  it("元の値に戻したセルは送らない", () => {
    const before = excelGrid(sheet);
    const changed = setCells(before, [{ row: "1", column: "2", value: "1" }]);
    const back = setCells(changed, [{ row: "1", column: "2", value: "50000" }]);
    expect(excelCells("s1", before, back)).toEqual([]);
  });

  it("見え方は、直すまではファイルの物を使う", () => {
    const look = excelLook(sheet);
    expect(look("1", "2", "50000")).toEqual({ shown: "50,000", align: "right" });
    expect(look("1", "2", "60000")).toEqual({ align: "right" });
    expect(look("1", "0", "保守点検")).toEqual({});
    expect(look("2", "2", "50000")?.locked).toContain("式");
  });

  it("貼り付けても、式のセルは変えず、行も列も足さない", () => {
    const before = excelGrid(sheet);
    const look = excelLook(sheet);
    const { sheet: now, dropped } = pasteCells(
      before,
      before.rows,
      { row: 1, column: 1 },
      [["1", "2"], ["3"], ["4"]],
      null,
      ({ row, column }) => !look(row, column, "")?.locked,
    );
    expect(excelCells("s1", before, now)).toEqual([{ sheet: "s1", row: 1, column: 2, value: "1" }]);
    expect(now.rows).toHaveLength(3);
    expect(dropped).toEqual({ cells: 1, rows: 1, columns: 1 });
  });
});

describe("CSV", () => {
  const before = csvGrid([["名前", "数"], ["山田", "1"], ["佐藤"]]);

  it("長いセルは編集を禁止し、同じ行の変更でも元の値を保つ", () => {
    const long = "あ".repeat(10_001);
    const first = csvGrid([[long, "1"]]);
    const look = csvLook(first);
    expect(look("row-0", "col-0")?.locked).toBeTruthy();
    expect(look("row-0", "col-1")).toBeUndefined();
    const edited = setCells(first, [{ row: "row-0", column: "col-1", value: "2" }]);
    expect(csvEdit(first, edited)).toMatchObject({ rows: [{ cells: [long, "2"] }] });
  });

  it("触っていない行は中身を送らない", () => {
    const now = setCells(before, [{ row: "row-1", column: "col-1", value: "2" }]);
    expect(csvEdit(before, now)).toEqual({
      kind: "csv",
      columns: [0, 1],
      rows: [
        { from: 0, cells: null },
        { from: 1, cells: ["山田", "2"] },
        { from: 2, cells: null },
      ],
    });
  });

  it("最後に足したままの空の行は書かない", () => {
    const now = insertRows(before, 3, 2, limits);
    const filled = setCells(now, [{ row: now.rows[3]!.id, column: "col-0", value: "鈴木" }]);
    const edit = csvEdit(before, filled);
    expect(edit.kind === "csv" && edit.rows.map((row) => row.cells)).toEqual([
      null,
      null,
      null,
      ["鈴木", ""],
    ]);
  });

  it("足した行と列は、元の場所が無いと分かる", () => {
    const wider = insertColumn(insertRows(before, 1, 1, limits), 1, limits);
    const edit = csvEdit(before, wider);
    expect(edit).toMatchObject({ columns: [0, null, 1] });
    expect(edit.kind === "csv" && edit.rows.map((row) => row.from)).toEqual([0, null, 1, 2]);
    expect(edit.kind === "csv" && edit.rows[2]!.cells).toEqual(["山田", "", "1"]);
  });
});
