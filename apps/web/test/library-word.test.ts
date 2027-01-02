// @vitest-environment jsdom
// Requires features: library
import type { WordDoc, WordNode, WordNumbering } from "@niho-finance/office/types";
import type { Command } from "@tiptap/pm/state";
import { Editor } from "@tiptap/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  addRowBelow,
  pasteIntoCells,
  removeRow,
  splitLine,
  wordExtensions,
} from "@/app/library/editor/word-extensions";

const numbering: WordNumbering = {
  "1": {
    group: "0",
    levels: [{ start: 1, restart: false, format: "decimal", text: "第%1条", legal: false }],
  },
};
const num = { id: "1", level: 0 };
const line = (src: number, text: string, attrs = {}, type = "paragraph"): WordNode => ({
  type,
  attrs: { src, like: src, num: null, align: null, indent: 0, ...attrs },
  ...(text ? { content: [{ type: "text", text }] } : {}),
});
const cell = (src: number, text: string): WordNode => ({
  type: "tableCell",
  attrs: { src, colspan: 1, rowspan: 1, colwidth: null },
  content: [line(src + 1, text)],
});
const contract: WordDoc = {
  type: "doc",
  content: [
    line(1, "業務委託契約書", { align: "center", level: 1 }, "heading"),
    line(2, "（目的）", { num, level: 2 }, "heading"),
    line(3, "甲は乙に業務を委託する。", { indent: 1 }),
    line(4, "（期間）", { num, level: 2 }, "heading"),
    line(5, "契約の期間は1年とする。", { indent: 1 }),
    {
      type: "table",
      attrs: { src: 10 },
      content: [
        {
          type: "tableRow",
          attrs: { src: 11 },
          content: [cell(20, "品目"), cell(22, "金額")],
        },
        {
          type: "tableRow",
          attrs: { src: 12 },
          content: [cell(24, "保守"), cell(26, "50,000円")],
        },
      ],
    },
    {
      type: "paragraph",
      attrs: { src: 6, like: 6, num: null, align: null, indent: 0 },
      content: [
        { type: "text", text: "印" },
        { type: "keep", attrs: { src: 30, label: "画像", text: "" } },
      ],
    },
  ],
};

let editor: Editor;
function open(content: WordDoc = contract) {
  editor = new Editor({
    extensions: wordExtensions("version-1", numbering),
    content,
    enableContentCheck: true,
    editorProps: {
      handlePaste: (view, _event, slice) => pasteIntoCells(slice)(view.state, view.dispatch),
    },
  });
  return editor;
}
afterEach(() => {
  editor.destroy();
});

/** Puts the caret `offset` letters into the line that holds the text. */
function at(text: string, offset = 0) {
  let place = -1;
  editor.state.doc.descendants((node, pos) => {
    if (place < 0 && node.isTextblock && node.textContent === text) place = pos + 1 + offset;
  });
  expect(place).toBeGreaterThan(0);
  editor.commands.setTextSelection(place);
}
const run = (command: Command) => command(editor.state, editor.view.dispatch);
const paste = (html: string) => editor.view.pasteHTML(html, new Event("paste") as ClipboardEvent);
const blocks = () => (editor.getJSON() as WordDoc).content;
const numbers = () =>
  [...editor.view.dom.querySelectorAll("[data-num]")].map(
    (element) => `${element.getAttribute("data-num")}${element.textContent}`,
  );

describe("Word の段落", () => {
  it("読んだだけなら、ファイルの物から何も変わらない", () => {
    expect(JSON.parse(JSON.stringify(open().getJSON()))).toMatchObject(contract);
  });

  it("途中で分けると、後ろが新しい段落になり、書式と番号を受け継ぐ", () => {
    open();
    at("甲は乙に業務を委託する。", 2);
    run(splitLine);
    expect(blocks().slice(2, 4)).toMatchObject([
      { attrs: { src: 3, like: 3 }, content: [{ text: "甲は" }] },
      { attrs: { src: null, like: 3, indent: 1 }, content: [{ text: "乙に業務を委託する。" }] },
    ]);
  });

  it("頭で改行すると、元の段落はそのまま下へ動く", () => {
    open();
    at("契約の期間は1年とする。");
    run(splitLine);
    expect(blocks().slice(4, 6)).toMatchObject([{ attrs: { src: null } }, { attrs: { src: 5 } }]);
  });

  it("見出しの次の行は、その下の本文と同じ形にする", () => {
    open();
    at("（目的）", 4);
    run(splitLine);
    expect(blocks()[2]).toMatchObject({
      type: "paragraph",
      attrs: { src: null, like: 3, num: null, indent: 1 },
    });
  });

  it("番号はその場で振り直す", () => {
    open();
    expect(numbers()).toEqual(["第1条（目的）", "第2条（期間）"]);
    at("（目的）", 1);
    run(splitLine);
    expect(numbers()).toEqual(["第1条（", "第2条目的）", "第3条（期間）"]);
  });

  it("番号の付いた空の段落で改行すると、番号が外れる", () => {
    open({ type: "doc", content: [line(1, "一つめ", { num }), line(2, "", { num })] });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    run(splitLine);
    expect(blocks()).toHaveLength(2);
    expect(blocks()[1]).toMatchObject({ attrs: { src: 2, num: null } });
  });
});

describe("Word の表", () => {
  it("行を足すと、上の行と同じ段落の形になる", () => {
    open();
    at("保守");
    run(addRowBelow);
    const rows = blocks()[5]!.content!;
    expect(rows).toHaveLength(3);
    expect(rows[2]).toMatchObject({
      attrs: { src: null },
      content: [
        { attrs: { src: null }, content: [{ attrs: { src: null, like: 25 } }] },
        { attrs: { src: null }, content: [{ attrs: { src: null, like: 27 } }] },
      ],
    });
  });

  it("縦に結合したセルの下の行も足して消せる", () => {
    const merged = structuredClone(contract);
    const [first, second] = merged.content[5]!.content!;
    first!.content![0]!.attrs!.rowspan = 2;
    second!.content!.shift();
    open(merged);
    at("金額");
    run(addRowBelow);
    expect(blocks()[5]!.content![0]!.content![0]!.attrs!.rowspan).toBe(3);
    at("金額");
    run(removeRow);
    expect(blocks()[5]!.content).toHaveLength(2);
    expect(blocks()[5]!.content![0]!.content![0]!.attrs).toMatchObject({ src: 20, rowspan: 2 });
  });

  it("貼り付けた表はセルに入れ、列も行も増やさない", () => {
    open();
    at("保守");
    paste(
      "<table><tr><td>点検</td><td>30,000円</td><td>備考</td></tr><tr><td>余り</td></tr></table>",
    );
    const table = blocks()[5]!.content!;
    expect(table).toHaveLength(2);
    expect(table[1]!.content).toMatchObject([
      { attrs: { src: 24 }, content: [{ attrs: { src: 25 }, content: [{ text: "点検" }] }] },
      { attrs: { src: 26 }, content: [{ attrs: { src: 27 }, content: [{ text: "30,000円" }] }] },
    ]);
  });
});

describe("Word への貼り付け", () => {
  it("同じ部品は 1 つだけにし、写しは新しい段落と文字になる", () => {
    open();
    const copy = blocks()[2]!;
    editor.commands.insertContentAt(editor.state.doc.content.size, [copy, blocks()[6]!]);
    expect(blocks().slice(7)).toMatchObject([
      { attrs: { src: null, like: 3, indent: 1 } },
      { attrs: { src: null, like: 6 }, content: [{ text: "印" }] },
    ]);
    expect(blocks()[6]!.content![1]).toMatchObject({ type: "keep", attrs: { src: 30 } });
  });

  it("ほかの所の表と見出しは文字にする", () => {
    open();
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    paste("<h1>見出し</h1><table><tr><td>あ</td><td>い</td></tr></table><p>次</p>");
    const pasted = blocks().slice(6);
    expect(pasted.every((node) => node.type === "paragraph")).toBe(true);
    expect(editor.getText()).toContain("あ\tい");
    expect(pasted.at(-1)).toMatchObject({ attrs: { src: null, num: null } });
  });
});
