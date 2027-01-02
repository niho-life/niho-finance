import { expect, it } from "vitest";
import {
  createExcel,
  createMarkdown,
  createWord,
  imageSize,
  readOffice,
  tableCells,
  writeOffice,
} from "../src";
import { get } from "./fixtures";
import { numberLabels } from "../src/numbering";

it("文書の部品を Word に置き、見出し・文字・結合した表を読み直して編集する", () => {
  const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const cell = (text: string, attrs = {}, type = "tableCell") => ({
    type,
    attrs,
    content: [p(text)],
  });
  const bytes = createWord({
    title: "例",
    images: new Map([
      ["pic", { width: 1000, height: 500, mime: "image/png", bytes: new Uint8Array([1, 2]) }],
    ]),
    doc: {
      content: [
        ...[1, 2, 3].map((level) => ({
          ...p("見出し" + level),
          type: "heading",
          attrs: { level },
        })),
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "A & B",
              marks: [{ type: "bold" }, { type: "italic" }, { type: "strike" }],
            },
            { type: "hardBreak" },
            {
              type: "text",
              text: "リンク",
              marks: [{ type: "link", attrs: { href: "https://example.com/" } }],
            },
          ],
        },
        {
          type: "orderedList",
          attrs: { start: 5 },
          content: [
            {
              type: "listItem",
              content: [
                p("番号"),
                { type: "bulletList", content: [{ type: "listItem", content: [p("内側")] }] },
              ],
            },
          ],
        },
        {
          type: "taskList",
          content: [
            { type: "taskItem", attrs: { checked: true }, content: [p("済")] },
            { type: "taskItem", content: [p("未")] },
          ],
        },
        { type: "blockquote", content: [p("引用")] },
        { type: "horizontalRule" },
        { type: "image", attrs: { id: "pic" } },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [cell("項目", { colspan: 3, colwidth: [70, 80, 90] }, "tableHeader")],
            },
            {
              type: "tableRow",
              content: [cell("共通", { rowspan: 2 }), cell("右", { colspan: 2 })],
            },
            { type: "tableRow", content: [cell("甲"), cell("乙")] },
          ],
        },
      ],
    },
  });
  const result = readOffice("word", bytes);
  if (result.kind !== "word") throw new Error();
  const { doc, numbering } = result;
  expect(doc.content.slice(0, 3).map((n) => n.attrs?.level)).toEqual([1, 2, 3]);
  expect(doc.content[3]?.content).toMatchObject([
    { text: "A & B", marks: [{ type: "bold" }, { type: "italic" }, { type: "strike" }] },
    { type: "hardBreak" },
    { attrs: { text: "リンク" } },
  ]);
  expect(
    numberLabels(
      [
        { id: "1", level: 0 },
        { id: "2", level: 1 },
      ],
      numbering,
    ),
  ).toEqual(["5.", "•"]);
  expect(doc.content.slice(6, 9).map((n) => n.content?.[0]?.text)).toEqual([
    "☑ 済",
    "☐ 未",
    "引用",
  ]);
  expect(doc.content[10]?.content?.[0]?.attrs?.label).toBe("画像");
  expect(get(bytes, "word/document.xml")).toContain('cx="5943600"');
  const table = doc.content.at(-1)!;
  expect(table.type).toBe("table");
  expect(table.content?.[0]?.content?.[0]?.attrs).toMatchObject({
    colspan: 3,
    colwidth: [70, 80, 90],
  });
  expect(table.content?.[1]?.content?.[0]?.attrs?.rowspan).toBe(2);
  const text = table.content![2]!.content![1]!.content![0]!.content![0]!;
  expect(text.text).toBe("乙");
  text.text = "丙";
  expect(writeOffice("word", bytes, { kind: "word", doc })).not.toEqual(bytes);
});

it("Excel の文字・数・日付を読み直し、式にせずセルを編集する", () => {
  const values = [
    "=1+1",
    "007",
    "-12",
    "2027-01-02",
    "2027-02-30",
    "123",
    "_x0041_",
    "1234.5",
    "1",
  ];
  const columns = values.map((name, i) => ({
    id: String(i),
    type: ["text", "number", "number", "date", "date", "text", "select", "number", "check"][i]!,
    name,
    width: 120,
  }));
  const bytes = createExcel({
    title: "'架空/表:[]'".repeat(7),
    sheet: { columns, rows: [{ cells: Object.fromEntries(values.entries()) }] },
  });
  const result = readOffice("excel", bytes);
  if (result.kind !== "excel") throw new Error();
  const sheet = result.sheets[0]!;
  expect(sheet.name.length).toBeLessThanOrEqual(31);
  expect(sheet.name).not.toMatch(/[/: [\]]/);
  expect(sheet.widths[0]).toBe(120);
  expect(sheet.locked).toBe(false);
  expect(Object.values(sheet.rowsWithCells[1]!).map((c) => c.value)).toEqual([
    ...values.slice(0, 8),
    "✓",
  ]);
  expect(sheet.rowsWithCells[1]![7]?.shown).toBe("1,234.5");
  expect(result.formulas).toBe(false);
  const xml = get(bytes, "xl/worksheets/sheet1.xml");
  expect(xml).toContain('state="frozen"');
  expect(xml).toContain("<v>-12</v>");
  expect(xml).toMatch(/<c r="D2" s="3"><v>\d+<\/v>/);
  expect(
    writeOffice("excel", bytes, {
      kind: "excel",
      cells: [{ sheet: sheet.id, row: 1, column: 0, value: "改訂" }],
    }),
  ).not.toEqual(bytes);
});

it("文字の記号を逃がして、入れ子・チェック・表・画像の場所を保つ", () => {
  const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const text = createMarkdown(
    {
      content: [
        p("# *[例](a)\\_"),
        {
          type: "orderedList",
          attrs: { start: 3 },
          content: [
            {
              type: "listItem",
              content: [
                p("親"),
                {
                  type: "taskList",
                  content: [{ type: "taskItem", attrs: { checked: true }, content: [p("子")] }],
                },
              ],
            },
          ],
        },
        {
          type: "table",
          content: [
            { type: "tableRow", content: [{ type: "tableHeader", content: [p("列|名")] }] },
          ],
        },
        { type: "image", attrs: { id: "pic", alt: "図" } },
      ],
    },
    new Map([["pic", "pic.png"]]),
  );
  expect(text).toContain("\\# \\*\\[例\\](a)\\\\\\_");
  expect(text).toContain("3. 親\n   - [x] 子");
  expect(text).toContain("| 列\\|名 |\n| --- |");
  expect(text).toContain("![図](images/pic.png)");
});

it("まとめたセルを、表のどの行からも同じ列で数える", () => {
  const cell = (id: string, attrs = {}) => ({ type: "tableCell", attrs: { id, ...attrs } });
  const line = (...content: ReturnType<typeof cell>[]) => ({ type: "tableRow", content });
  const { widths, sized, rows } = tableCells([
    line(cell("a", { rowspan: 2, colwidth: [50] }), cell("b", { colspan: 2 })),
    line(cell("c"), cell("d")),
  ]);
  expect([widths, sized]).toEqual([[50, 100, 100], true]);
  expect(rows.map((row) => row.map((c) => [c.node.attrs?.id, c.span, c.line, c.down]))).toEqual([
    [
      ["a", 1, 0, 2],
      ["b", 2, 0, 1],
    ],
    [
      ["a", 1, 1, 2],
      ["c", 1, 0, 1],
      ["d", 1, 0, 1],
    ],
  ]);
  expect(tableCells([line(cell("a"))]).sized).toBe(false);
});

it("画像の大きさを、ファイルの頭から読む", () => {
  const bytes = (hex: string) => new Uint8Array(Buffer.from(hex.replaceAll(" ", ""), "hex"));
  const png = bytes("89504e470d0a1a0a 0000000d 49484452 00000320 0000012c");
  expect(imageSize(png)).toEqual({ width: 800, height: 300 });
  const jpeg = bytes("ffd8 ffe0 0004 0000 ffc4 0004 0000 ffc0 0011 08 012c 0320 03 000000");
  expect(imageSize(jpeg)).toEqual({ width: 800, height: 300 });
  const webp = (kind: string, rest: string) =>
    bytes("52494646 00000000 57454250" + Buffer.from(kind).toString("hex") + "00000000" + rest);
  expect(imageSize(webp("VP8X", "00000000 1f0300 2b0100 0000"))).toEqual({
    width: 800,
    height: 300,
  });
  expect(imageSize(webp("VP8 ", "000000 9d012a 2003 2c01 0000"))).toEqual({
    width: 800,
    height: 300,
  });
  expect(imageSize(new Uint8Array([1, 2]))).toBeNull();
});
