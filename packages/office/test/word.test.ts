import { expect, it } from "vitest";
import { readOffice, writeOffice, type WordDoc } from "../src";
import { numberLabels } from "../src/numbering";
import { pack, unpack } from "../src/zip";
import { get, word, wordPath, paragraph } from "./fixtures";

function read(bytes: Uint8Array) {
  const result = readOffice("word", bytes);
  if (result.kind !== "word") throw new Error();
  return result;
}
const write = (bytes: Uint8Array, doc: WordDoc) =>
  writeOffice("word", bytes, { kind: "word", doc });
it("番号・スタイル・変更履歴・コメント・部品を読み、無変更なら元の bytes を返す", () => {
  const bytes = word();
  const { doc, notes, numbering } = read(bytes);
  expect(notes).toEqual([
    { label: "変更履歴", count: 2 },
    { label: "コメント", count: 1 },
  ]);
  expect(doc.content[0]?.attrs?.label).toBe("目次");
  expect(doc.content[1]?.attrs).toMatchObject({ num: { id: "1", level: 0 }, level: 2 });
  expect(
    numberLabels(
      [0, 1, 2].map((level) => ({ id: "1", level })),
      numbering,
    ),
  ).toEqual(["第1条", "(1)", "①"]);
  expect(
    doc.content[2]?.content?.filter((n) => n.type === "keep").map((n) => n.attrs?.label),
  ).toEqual(["画像", "脚注", "差し込みの欄"]);
  expect(doc.content[2]?.content?.[2]?.attrs?.text).toBe("注釈");
  expect(doc.content[3]?.content?.[0]?.content?.[0]?.attrs).toMatchObject({
    rowspan: 2,
    colwidth: [60],
  });
  expect(write(bytes, doc)).toBe(bytes);
});
it("Word の「表題」のスタイルは、段落のレベルが無くても見出しに見せる", () => {
  const files = unpack(word());
  const styles = new TextDecoder().decode(files.get("word/styles.xml"));
  files.set(
    "word/styles.xml",
    new TextEncoder().encode(
      styles
        .replace('<a:outlineLvl a:val="1"/>', "")
        .replace('a:styleId="base">', 'a:styleId="base"><a:name a:val="Title"/>'),
    ),
  );
  expect(read(pack(files)).doc.content[1]).toMatchObject({ type: "heading", attrs: { level: 1 } });
});
it("段落の前後の XML とヘッダーを保ち、下線の中だけ直す", () => {
  const bytes = word(),
    { doc } = read(bytes);
  doc.content[1]!.content![1]!.text = " 例 ";
  const result = write(bytes, doc),
    xml = get(result, wordPath);
  const [before, after] = get(bytes, wordPath).split(paragraph);
  expect(xml.startsWith(before!)).toBe(true);
  expect(xml.endsWith(after!)).toBe(true);
  expect(xml).toContain('<a:sz a:val="24"/>');
  expect(xml).toContain(" 例 ");
  expect(get(result, "word/header.xml")).toBe(get(bytes, "word/header.xml"));
  expect(read(result).doc.content[1]?.content).toEqual(doc.content[1]?.content);
});
it("分割と番号解除、重複した段落、削除した区切りを扱う", () => {
  const bytes = word(),
    { doc } = read(bytes);
  const copy = structuredClone(doc.content[1]!);
  copy.attrs!.num = null;
  copy.content = copy.content!.slice(1);
  doc.content.splice(2, 0, copy);
  doc.content.pop();
  const result = write(bytes, doc);
  expect(read(result).doc.content[2]?.attrs?.num).toBeNull();
  expect(get(result, wordPath)).toContain('w:val="0"');
  expect(get(result, wordPath)).toContain('<a:pgSz a:w="800"/>');
  expect(get(result, wordPath)).toContain('<a:headerReference r:id="r3"/>');
});
it("部品を移動し、重複・偽の src・未知の node を捨てる", () => {
  const bytes = word(),
    { doc } = read(bytes);
  const nodes = doc.content[2]!.content!;
  const image = nodes[1]!;
  doc.content[1]!.content!.push(
    image,
    image,
    { type: "keep", attrs: { src: 99999 } },
    { type: "unknown" },
  );
  doc.content[2]!.content = nodes.filter((n) => n.attrs?.label !== "脚注");
  const result = write(bytes, doc);
  const xml = get(result, wordPath);
  expect(xml.match(/<pic:pic/g)).toHaveLength(1);
  expect(xml).not.toContain("footnoteReference");
  expect(xml).not.toContain("<a:ins>");
});
it("行を足し、縦結合の先頭を移し、列の変更を拒む", () => {
  const bytes = word(),
    { doc } = read(bytes);
  const rows = doc.content[3]!.content!;
  const cell = rows[0]!.content![0]!;
  const added = structuredClone(rows[1]!);
  added.attrs!.src = null;
  added.content![0]!.attrs!.src = null;
  cell.attrs!.rowspan = 3;
  rows.push(added);
  const result = write(bytes, doc);
  expect(read(result).doc.content[3]?.content).toHaveLength(3);
  rows.shift();
  rows[0]!.content!.unshift(cell);
  cell.attrs!.rowspan = 2;
  expect(read(write(bytes, doc)).doc.content[3]?.content?.[0]?.content?.[0]?.attrs?.rowspan).toBe(
    2,
  );
  rows[0]!.content!.pop();
  expect(() => write(bytes, doc)).toThrow("表の列は変えられません");
});
it("同じ段落の複合フィールドの結果と前後の空白を残す", () => {
  const bytes = word(
    '  <a:p><a:r><a:t>前</a:t><a:fldChar a:fldCharType="begin"/><a:instrText>DATE</a:instrText><a:fldChar a:fldCharType="separate"/><a:t>今日</a:t><a:fldChar a:fldCharType="end"/><a:t>後</a:t></a:r></a:p>\n  <a:p/>',
  );
  const { doc } = read(bytes);
  expect(doc.content[0]?.content?.[1]?.attrs?.text).toBe("今日");
  doc.content[0]!.content![0]!.text = "新";
  const output = write(bytes, doc);
  expect(get(output, wordPath)).toContain("</a:p>\n  <a:p/>");
  expect(read(output).doc.content[0]?.content?.[1]?.attrs?.text).toBe("今日");
});
it("偽の段落番号を新規として扱い、片方のアンカーを取り除く", () => {
  const bytes = word(
    '<a:p><a:bookmarkStart a:id="1"/><a:r><a:t>甲</a:t></a:r></a:p><a:p><a:bookmarkEnd a:id="1"/></a:p>',
  );
  const { doc } = read(bytes);
  doc.content.pop();
  doc.content.push({
    type: "paragraph",
    attrs: { src: 99999 },
    content: [{ type: "text", text: "乙\u0000\ud800" }],
  });
  const result = write(bytes, doc);
  expect(get(result, wordPath)).not.toContain("bookmark");
  expect(read(result).doc.content[1]?.content?.[0]?.text).toBe("乙");
});
it("段落をまたぐ複合フィールドを目次として保つ", () => {
  const bytes = word(
    '<a:p><a:r><a:fldChar a:fldCharType="begin"/><a:instrText> TOC </a:instrText></a:r></a:p><a:p><a:r><a:t>項目</a:t><a:fldChar a:fldCharType="end"/></a:r></a:p>',
  );
  const { doc } = read(bytes);
  expect(doc.content).toHaveLength(1);
  expect(doc.content[0]?.attrs?.label).toBe("目次");
  expect(write(bytes, doc)).toBe(bytes);
});
