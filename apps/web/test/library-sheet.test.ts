import type { LibrarySheet } from "@niho-finance/db/library-body";
import { describe, expect, it } from "vitest";
import {
  changeColumn,
  displayCell,
  insertColumn,
  insertRows,
  misfit,
  moveColumn,
  moveRows,
  normalizeCell,
  parseTsv,
  pasteCells,
  removeColumn,
  setCells,
  toTsv,
  viewRows,
} from "@/lib/library/sheet";

const sheet: LibrarySheet = {
  columns: [
    { id: "namae1", name: "名前", type: "text", width: 160 },
    { id: "kingaku", name: "金額", type: "number", width: 120 },
    { id: "kigen1", name: "期限", type: "date", width: 120 },
  ],
  rows: [
    { id: "gyou01", cells: { namae1: "机", kingaku: "12000", kigen1: "2027-02-10" } },
    { id: "gyou02", cells: { namae1: "椅子", kingaku: "9000" } },
    { id: "gyou03", cells: { namae1: "棚", kigen1: "2027-01-20" } },
  ],
};
const names = (rows: readonly { cells: Record<string, string> }[]) =>
  rows.map((row) => row.cells.namae1);

describe("セルの値", () => {
  it.each([
    ["number", "¥1,200", "1200"],
    ["number", "１２００円", "1200"],
    ["number", "△1,200", "-1200"],
    ["number", "(300)", "-300"],
    ["number", "007", "7"],
    ["number", "-0", "0"],
    ["number", "3.50", "3.50"],
    ["number", "未定", "未定"],
    ["date", "2027/1/5", "2027-01-05"],
    ["date", "2027年1月5日", "2027-01-05"],
    ["date", "20270105", "2027-01-05"],
    ["date", "2027/2/30", "2027/2/30"],
    ["check", "TRUE", "1"],
    ["check", "○", "1"],
    ["check", "FALSE", ""],
    ["text", "007", "007"],
  ] as const)("%s の %s を %s で持つ", (type, text, kept) => {
    expect(normalizeCell(type, text)).toBe(kept);
  });

  it("年の無い日付は今年にする", () => {
    expect(normalizeCell("date", "1/5")).toBe(`${new Date().getFullYear()}-01-05`);
  });

  it("桁の多い数も崩さずに区切る", () => {
    expect(displayCell("number", "12345678901234567890.05")).toBe("12,345,678,901,234,567,890.05");
    expect(displayCell("number", "-1200")).toBe("-1,200");
    expect(displayCell("date", "2027-01-05")).toBe("2027/01/05");
    expect(displayCell("number", "未定")).toBe("未定");
  });

  it("種類に合わない値は残し、合わないと分かる", () => {
    const changed = changeColumn(sheet, "namae1", { type: "number" });
    expect(changed.rows).toBe(sheet.rows);
    expect(misfit({ ...changed.columns[0]!, type: "number" }, "机")).toBe(true);
    expect(misfit({ ...changed.columns[0]!, type: "number" }, "1,000")).toBe(false);
  });
});

describe("行と列", () => {
  it("列を動かしても、値は同じ列に付いていく", () => {
    const next = moveColumn(sheet, "namae1", 1);
    expect(next.columns.map((column) => column.id)).toEqual(["kingaku", "namae1", "kigen1"]);
    expect(next.rows).toBe(sheet.rows);
  });

  it("行をまとめて動かし、端では動かさない", () => {
    const two = new Set(["gyou02", "gyou03"]);
    expect(names(moveRows(sheet, two, -1).rows)).toEqual(["椅子", "棚", "机"]);
    expect(names(moveRows(sheet, two, 1).rows)).toEqual(["机", "椅子", "棚"]);
    expect(names(moveRows(sheet, new Set(["gyou01"]), 1).rows)).toEqual(["椅子", "机", "棚"]);
  });

  it("列を消すと値も消え、最後の列は消せない", () => {
    const next = removeColumn(sheet, "kingaku");
    expect(next.rows[0]?.cells).toEqual({ namae1: "机", kigen1: "2027-02-10" });
    const one = removeColumn(next, "kigen1");
    expect(removeColumn(one, "namae1").columns).toHaveLength(1);
  });

  it("上限を越えて増やさない", () => {
    expect(insertRows(sheet, 3, 5_000).rows).toHaveLength(2_000);
    let wide = sheet;
    for (let count = 0; count < 60; count += 1) wide = insertColumn(wide, wide.columns.length);
    expect(wide.columns).toHaveLength(50);
    expect(new Set(wide.columns.map((column) => column.name)).size).toBe(50);
  });

  it("選択肢にすると、いまある値が最初の選択肢になる", () => {
    const next = changeColumn(sheet, "namae1", { type: "select" });
    expect(next.columns[0]?.options).toEqual(["机", "椅子", "棚"]);
    expect(changeColumn(next, "namae1", { type: "text" }).columns[0]).not.toHaveProperty("options");
  });

  it("空にした値はキーごと消え、変わらなければ同じ物を返す", () => {
    const next = setCells(sheet, [{ row: "gyou01", column: "namae1", value: "" }]);
    expect(next.rows[0]?.cells).not.toHaveProperty("namae1");
    expect(next.rows[1]).toBe(sheet.rows[1]);
    expect(setCells(sheet, [{ row: "gyou01", column: "namae1", value: "机" }])).toBe(sheet);
  });
});

describe("見る人ごとの並べ替えと絞り込み", () => {
  it("数は数として並べ、空は両方の向きで最後", () => {
    expect(names(viewRows(sheet, { column: "kingaku", down: false }, []))).toEqual([
      "椅子",
      "机",
      "棚",
    ]);
    expect(names(viewRows(sheet, { column: "kingaku", down: true }, []))).toEqual([
      "机",
      "椅子",
      "棚",
    ]);
  });

  it("見えている書き方でも、持っている書き方でも見つかる", () => {
    for (const text of ["12,000", "12000", "１２０００"])
      expect(names(viewRows(sheet, null, [{ column: "kingaku", text }]))).toEqual(["机"]);
    expect(names(viewRows(sheet, null, [{ column: "kigen1", values: [""] }]))).toEqual(["椅子"]);
  });
});

describe("コピーと貼り付け", () => {
  it("引用符・改行・タブの入ったセルを読み書きできる", () => {
    const text = 'あ\t"改行\nあり"\t"引用""符"""\r\n\tう\t"途中"の引用\r\n';
    const cells = parseTsv(text);
    expect(cells).toEqual([
      ["あ", "改行\nあり", '引用"符"'],
      ["", "う", '途中"の引用'.replace("途中", '"途中')],
    ]);
    const columns = sheet.columns.map((column) => ({ ...column, type: "text" as const }));
    const rows = cells.map((row, at) => ({
      id: `tmp00${at}`,
      cells: Object.fromEntries(columns.map((column, right) => [column.id, row[right] ?? ""])),
    }));
    expect(parseTsv(toTsv(rows, columns))).toEqual(cells);
  });

  it("足りない行と列を足して貼り付ける", () => {
    const { sheet: next, dropped } = pasteCells(sheet, sheet.rows, { row: 2, column: 2 }, [
      ["2027/3/1", "新しい列"],
      ["", "次の行"],
    ]);
    expect(next.columns).toHaveLength(4);
    expect(next.rows).toHaveLength(4);
    expect(next.rows[2]?.cells.kigen1).toBe("2027-03-01");
    expect(next.rows[3]?.cells[next.columns[3]!.id]).toBe("次の行");
    expect(dropped).toEqual({ rows: 0, columns: 0, cells: 0 });
  });

  it("絞り込んだまま貼ると、見えている行にだけ入る", () => {
    const shown = viewRows(sheet, null, [{ column: "kigen1", text: "2027" }]);
    const { sheet: next } = pasteCells(sheet, shown, { row: 0, column: 1 }, [["1"], ["2"]]);
    expect(next.rows.map((row) => row.cells.kingaku)).toEqual(["1", "9000", "2"]);
  });

  it("入りきらなかった数を返す", () => {
    const many = Array.from({ length: 2_100 }, () => ["1"]);
    const { sheet: next, dropped } = pasteCells(sheet, sheet.rows, { row: 0, column: 0 }, many);
    expect(next.rows).toHaveLength(2_000);
    expect(dropped.rows).toBe(100);
    const fixed = pasteCells(sheet, sheet.rows, { row: 2, column: 2 }, [["a", "b"], ["c"]], null);
    expect(fixed.dropped).toEqual({ rows: 1, columns: 1, cells: 0 });
  });
});
