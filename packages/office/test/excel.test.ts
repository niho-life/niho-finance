import { it, expect } from "vitest";
import { readOffice, writeOffice } from "../src";
import { formatNumber, numericInput } from "../src/format";
import { pack, unpack } from "../src/zip";
import { excel, get, sheetPath } from "./fixtures";
function read(bytes: Uint8Array) {
  const result = readOffice("excel", bytes);
  if (result.kind !== "excel") throw new Error();
  return result;
}
const edit = (bytes: Uint8Array, row: number, column: number, value: string, sheet = "8") =>
  writeOffice("excel", bytes, { kind: "excel", cells: [{ row, column, value, sheet }] });
it("書式・式・共有文字列・保護と空きを読む", () => {
  const result = read(excel());
  expect(result.formulas).toBe(true);
  expect(result.sheets).toHaveLength(2);
  expect(result.sheets[1]?.locked).toBe(true);
  const sheet = result.sheets[0]!;
  expect(sheet.widths.slice(0, 3)).toEqual([89, 64, 0]);
  expect(sheet.widths).toHaveLength(13);
  expect(sheet.rows).toBe(36);
  const cells = sheet.rowsWithCells[0]!;
  expect(cells[0]).toMatchObject({ shown: "¥1,234", value: "1234" });
  expect(cells[1]?.value).toBe("8%");
  expect(cells[2]?.value).toBe("2027-01-05");
  expect(cells[3]?.shown).toBe("令和9年1月5日");
  expect(cells[4]?.shown).toBe("(¥500)");
  expect(cells[5]?.value).toBe("共有");
  expect(cells[7]?.formula).toBe(true);
});
it("まだ計算していない式は、空ではなく式を見せる", () => {
  const files = unpack(excel());
  const xml = new TextDecoder().decode(files.get(sheetPath));
  const bare = xml.replace('<f t="shared" si="0">A1</f><v>1234</v>', "<f>A1</f><v/>");
  expect(bare).not.toBe(xml);
  files.set(sheetPath, new TextEncoder().encode(bare));
  expect(read(pack(files)).sheets[0]!.rowsWithCells[0]![6]).toMatchObject({
    formula: true,
    shown: "=A1",
  });
});
it("編集を禁止したセルを守る", () => {
  const bytes = excel();
  for (const [row, col] of [
    [0, 6],
    [0, 7],
    [1, 3],
    [2, 1],
    [3, 0],
    [5, 1],
    [4, 5],
    [36, 0],
    [0, 13],
  ] as const)
    expect(() => edit(bytes, row, col, "1")).toThrow("このセルは直せません");
  for (const sheet of ["9", "10", "11"])
    expect(() => edit(bytes, 0, 0, "1", sheet)).toThrow("このセルは直せません");
});
it("新規の行とセルに書式を継ぎ、再計算を設定して他のシートを保つ", () => {
  const bytes = excel();
  const result = writeOffice("excel", bytes, {
    kind: "excel",
    cells: [
      { sheet: "8", row: 1, column: 0, value: "R9.1.5" },
      { sheet: "8", row: 7, column: 0, value: "1,200" },
      { sheet: "8", row: 7, column: 3, value: "0123" },
      { sheet: "8", row: 7, column: 4, value: "=3+4" },
      { sheet: "8", row: 7, column: 0, value: "¥2,400" },
    ],
  });
  const data = read(result);
  expect(data.recalculates).toBe(true);
  expect(data.sheets[0]?.rowsWithCells[1]?.[0]?.value).toBe("2027-01-05");
  expect(data.sheets[0]?.rowsWithCells[7]?.[0]?.shown).toBe("¥2,400");
  expect(data.sheets[0]?.rowsWithCells[7]?.[3]?.value).toBe("0123");
  expect(data.sheets[0]?.rowsWithCells[7]?.[4]?.value).toBe("=3+4");
  expect(get(result, "xl/book.xml")).toContain('<calcPr fullCalcOnLoad="1"/><extLst/>');
  expect(get(result, sheetPath)).toContain('ref="A1:H8"');
  expect(get(result, sheetPath)).toContain('r="8" spans="1:5"');
  for (const path of ["xl/b.xml", "xl/c.xml"]) expect(get(result, path)).toBe(get(bytes, path));
  expect(edit(bytes, 0, 0, "1234")).toBe(bytes);
});
it("空にしても書式を保ち、真偽値を更新する", () => {
  const bytes = excel();
  const result = edit(edit(bytes, 0, 0, ""), 1, 1, "FALSE");
  expect(get(result, sheetPath)).toContain('<c r="A1" s="1"></c>');
  expect(read(result).sheets[0]?.rowsWithCells[1]?.[1]?.value).toBe("FALSE");
});
it("日付の基準・書式と文字を判定する", () => {
  expect(formatNumber(0.1 + 0.2, "General", false)).toEqual({ value: "0.3", align: "right" });
  expect(formatNumber(1e-8, "General", false).value).toBe("0.00000001");
  expect(formatNumber(46392 + 9.5 / 24, "yyyy/m/d h:mm", false).value).toBe("2027-01-05 09:30");
  expect(formatNumber(0, '0;[赤](0);"なし"', false).shown).toBe("なし");
  expect(numericInput("8%", "0%", false)).toBe("0.08");
  expect(numericInput("123", "@", false)).toBeUndefined();
  expect(formatNumber(60, "yyyy-mm-dd", false).value).toBe("1900-02-29");
  expect(formatNumber(0, "yyyy-mm-dd", true).value).toBe("1904-01-01");
  const duration = formatNumber(1.5, "[h]:mm", false);
  expect(duration.shown ?? duration.value).toBe("36:00");
  expect(formatNumber(1.5, "[h]:mm", false).value).toBe("36:00");
  expect(Number(numericInput("36:30", "[h]:mm", false))).toBeCloseTo(36.5 / 24);
  expect(numericInput("36:70", "[h]:mm", false)).toBeUndefined();
  expect(formatNumber(1234, "0.00E+00", false).value).toBe("1234");
  expect(numericInput("1234", "0.00E+00", false)).toBe("1234");
  expect(formatNumber(0.125, "0.0%", false).value).toBe("12.5%");
  expect(formatNumber(1234567, "#,##0,", false).shown).toBe("1,235");
  for (const value of ["2027/1/5", "2027年1月5日", "令和9年1月5日", "R9.1.5"])
    expect(numericInput(value, "yyyy/m/d", false)).toBe("46392");
  for (const value of ["0123", "012-345-6789", "1234567890123456"])
    expect(numericInput(value, "General", false)).toBeUndefined();
  expect(numericInput("（１，２３４）", "General", false)).toBe("-1234");
});
