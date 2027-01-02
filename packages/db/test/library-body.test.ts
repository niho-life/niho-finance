// Requires features: library
import { describe, expect, it } from "vitest";
import { SettingsError } from "../src/errors";
import {
  cleanDoc,
  cleanSheet,
  docImages,
  docText,
  emptySheet,
  LIBRARY_TEMPLATES,
  sheetText,
} from "../src/library-body";

const text = (value: string) => ({ type: "text", text: value });
const paragraph = (value: string) => ({ type: "paragraph", content: [text(value)] });
const doc = (...content: unknown[]) => ({ type: "doc", content });
const sheet = () => {
  let n = 0;
  return emptySheet(() => String(++n).padStart(6, "0"));
};

describe("文書", () => {
  it("許した子・属性・印だけを組み直し、危険なリンクの文字は残す", () => {
    const value = doc({
      type: "unknown",
      content: [
        {
          type: "heading",
          attrs: { level: 9, onclick: "x" },
          content: [
            {
              ...text("文字"),
              marks: [
                { type: "bold", attrs: { color: "red" } },
                { type: "code" },
                { type: "link", attrs: { href: "javascript:alert(1)" } },
              ],
            },
          ],
        },
        { type: "unknown" },
        { type: "image", attrs: { src: "https://example.invalid/external.png" } },
        {
          type: "image",
          attrs: { id: "image1", src: "https://example.invalid", onclick: "x", alt: "図" },
        },
      ],
    });
    const cleaned = cleanDoc(value);
    expect(cleaned).toEqual(
      doc(
        {
          type: "heading",
          attrs: { level: 3 },
          content: [{ ...text("文字"), marks: [{ type: "bold" }] }],
        },
        { type: "image", attrs: { id: "image1", alt: "図" } },
      ),
    );
    expect(cleanDoc(cleaned)).toEqual(cleaned);
    expect(docImages(cleaned)).toEqual(["image1"]);
    expect(docText(cleaned)).toBe("文字\n図");
    expect(cleanDoc(doc({ type: "unknown" }))).toEqual(LIBRARY_TEMPLATES.blank);
  });
  it("社内の道・https・mailto のみを残す", () => {
    for (const href of [
      "//example.invalid",
      "/a//b",
      "/\\example.invalid",
      "http://example.invalid",
      "javascript:alert(1)",
      "data:text/plain,x",
      "https://example.invalid\\x",
    ]) {
      expect(cleanDoc(doc({ ...text("例"), marks: [{ type: "link", attrs: { href } }] }))).toEqual(
        doc(text("例")),
      );
    }
    for (const href of ["/library/one", "https://example.invalid/", "mailto:a@example.invalid"]) {
      const value = doc({ ...text("例"), marks: [{ type: "link", attrs: { href } }] });
      expect(cleanDoc(value)).toEqual(value);
    }
  });
  it("表の結合を行列内に収め、セル間を空白にする", () => {
    const cell = (value: string, colspan = 1, rowspan = 1) => ({
      type: "tableCell",
      attrs: { colspan, rowspan, colwidth: [80, 90, 100, 110] },
      content: [paragraph(value)],
    });
    const row = (...content: unknown[]) => ({ type: "tableRow", content });
    const cleaned = cleanDoc(
      doc({
        type: "table",
        content: [
          row(cell("甲", 99, 99), cell("乙")),
          row(cell("丙", 99, 99), cell("丁"), cell("戊")),
        ],
      }),
    );
    const rows = cleaned.content[0]!.content!;
    expect(rows[0]!.content![0]!.attrs).toEqual({ colspan: 2, rowspan: 1, colwidth: [80, 90] });
    expect(rows[1]!.content![0]!.attrs).toMatchObject({ colspan: 1, rowspan: 1 });
    expect(docText(cleaned)).toBe("甲 乙\n丙 丁 戊");
    const merged = cleanDoc(
      doc({ type: "table", content: [row(cell("甲", 1, 9), cell("乙")), row(cell("丙"))] }),
    );
    expect(merged.content[0]!.content![0]!.content![0]!.attrs?.rowspan).toBe(2);
    expect(cleanDoc(merged)).toEqual(merged);
    expect(cleanDoc(cleaned)).toEqual(cleaned);
  });
  it("各行の横と縦の結合から列数を保つ", () => {
    const cell = (colspan: number, rowspan = 1) => ({
      type: "tableCell",
      attrs: { colspan, rowspan, colwidth: null },
      content: [paragraph("例")],
    });
    const row = (...content: unknown[]) => ({ type: "tableRow", content });
    const value = doc({
      type: "table",
      content: [row(cell(2), cell(1)), row(cell(1), cell(2))],
    });
    const cleaned = cleanDoc(value);
    expect(cleaned.content[0]!.content![0]!.content![0]!.attrs?.colspan).toBe(2);
    expect(cleaned.content[0]!.content![1]!.content![1]!.attrs?.colspan).toBe(2);
    expect(cleanDoc(cleaned)).toEqual(cleaned);
    const vertical = cleanDoc(
      doc({ type: "table", content: [row(cell(2, 2), cell(1)), row(cell(1))] }),
    );
    expect(vertical.content[0]!.content![0]!.content![0]!.attrs).toMatchObject({
      colspan: 2,
      rowspan: 2,
    });
    expect(cleanDoc(vertical)).toEqual(vertical);
  });
  it("深さとUTF-8の大きさを制限し、検索文字は10万字までにする", () => {
    let nested: unknown = paragraph("例");
    for (let i = 0; i < 21; i++) nested = { type: "blockquote", content: [nested] };
    for (const value of [nested, doc(paragraph("文".repeat(350000)))])
      expect(() => cleanDoc(value)).toThrow("文書が大きすぎます。分けてください");
    expect(docText(cleanDoc(doc(paragraph("𠮷".repeat(100001)))))).toBe("𠮷".repeat(100000));
  });
});

describe("表", () => {
  it("列に合わない文字を保ち、空の値と無い列を除く", () => {
    const value = sheet();
    expect(value.columns.map((c) => c.name)).toEqual(["列 1", "列 2", "列 3"]);
    expect(value.rows).toHaveLength(5);
    value.columns[0]!.type = "number";
    value.columns[0]!.width = 10;
    value.columns[1]!.type = "check";
    value.columns[1]!.width = 900;
    value.columns[2]!.type = "select";
    value.columns[2]!.options = ["甲", "乙"];
    value.rows[0]!.cells = { "000001": "文字", "000002": "1", "000003": "", "999999": "余分" };
    const cleaned = cleanSheet(value);
    expect(cleaned.columns.map((c) => c.width)).toEqual([60, 600, 160]);
    expect(cleaned.rows[0]!.cells).toEqual({ "000001": "文字", "000002": "1" });
    expect(sheetText(cleaned).split("\n")[1]).toBe("文字 1 ");
    expect(cleanSheet(cleaned)).toEqual(cleaned);
    expect(cleanSheet({ ...value, rows: [] }).rows).toEqual([]);
  });
  it("重複・不正な識別子、重複した選択肢を拒む", () => {
    const { columns, rows } = sheet();
    for (const value of [
      { columns: [...columns, columns[0]], rows },
      { columns, rows: [...rows, rows[0]] },
      { columns, rows: [{ id: columns[0]!.id, cells: {} }] },
      { columns: [{ ...columns[0], id: "ABC" }], rows },
      { columns: [{ ...columns[0], type: "select", options: ["甲", "甲"] }], rows },
    ])
      expect(() => cleanSheet(value)).toThrow(SettingsError);
  });
  it("列・行・セル・選択肢・JSONの上限を守る", () => {
    const { columns, rows } = sheet();
    const many = (count: number, length: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: "row" + String(i).padStart(4, "0"),
        cells: { "000001": "字".repeat(length) },
      }));
    expect(() => cleanSheet({ columns: [], rows })).toThrow("列");
    expect(() => cleanSheet({ columns: Array(51).fill(columns[0]), rows })).toThrow("50列");
    expect(() => cleanSheet({ columns, rows: many(2001, 0) })).toThrow("2,000行");
    expect(() => cleanSheet({ columns, rows: many(1, 10001) })).toThrow("10,000字");
    expect(() =>
      cleanSheet({
        columns: [{ ...columns[0], type: "select", options: Array(51).fill("甲") }],
        rows,
      }),
    ).toThrow("50個");
    expect(() => cleanSheet({ columns, rows: many(70, 10000) })).toThrow("表が大きすぎます");
  });
});
