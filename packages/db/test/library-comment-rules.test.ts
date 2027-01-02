import { describe, expect, it } from "vitest";
import { locateQuote, quoteAt } from "../src/library-comment-rules";

describe("資料の引用位置", () => {
  it("段落をまたいで選び、前に段落を足しても両端の空白を除いた位置を返す", () => {
    const text = "前書き\n  ひとつ\nふたつ  \n結び";
    const anchor = quoteAt(text, 4, text.indexOf("結び"))!;
    expect(anchor.quote).toBe("ひとつ\nふたつ");
    const updated = "追記\n" + text;
    expect(locateQuote(updated, anchor)).toEqual({ from: 9, to: 16 });
  });

  it("同じ文でも直前と直後の一致が最も長い所を選び、同点なら先頭を選ぶ", () => {
    const text = "赤い花が咲く。青い花が咲く。";
    const anchor = quoteAt(text, 9, 13)!;
    expect(locateQuote(text, anchor)).toEqual({ from: 9, to: 13 });
    expect(locateQuote(text, { quote: "花が咲く", before: "い", after: "。" })).toEqual({
      from: 2,
      to: 6,
    });
  });

  it("同じ引用が多数あっても後ろの候補の一致を見落とさない", () => {
    const text = "あ".repeat(500) + "いあ";
    expect(locateQuote(text, { quote: "あ", before: "い", after: "う" })).toEqual({
      from: 501,
      to: 502,
    });
  });

  it("選んだ文字の変更は前後から探し、削除や片側の欠落は位置を出さない", () => {
    const before = "あ".repeat(12);
    const after = "い".repeat(12);
    const anchor = { before, quote: "旧", after };
    expect(locateQuote(before + "新しい文" + after, anchor)).toEqual({ from: 12, to: 16 });
    expect(locateQuote(before + after, anchor)).toBeNull();
    expect(locateQuote(before.slice(1) + "新" + after, anchor)).toBeNull();
    expect(locateQuote(before + "新" + after.slice(1), anchor)).toBeNull();
    expect(locateQuote(before + "新".repeat(2001) + after, anchor)).toBeNull();
    expect(locateQuote(before + "😀".repeat(2000) + after, anchor)).toEqual({ from: 12, to: 4012 });
  });

  it("短い前後は全部が一致し、両方とも4字以上のときだけ使う", () => {
    const anchor = { before: "一二三四", quote: "旧", after: "五六七八" };
    expect(locateQuote("一二三四新五六七八", anchor)).toEqual({ from: 4, to: 5 });
    expect(locateQuote("一二三四新五六七八", { ...anchor, before: "二三四" })).toBeNull();
  });

  it("選択と前後の境界で絵文字を切らず、文字数の上限を守る", () => {
    const context = "😀".repeat(40);
    const text = "前" + context + "🌸" + context + "後";
    const anchor = quoteAt(text, 82, 83)!;
    expect(anchor).toEqual({ quote: "🌸", before: context, after: context });
    expect(locateQuote(text, anchor)).toEqual({ from: 81, to: 83 });
    expect(quoteAt("😀".repeat(1000), 0, 2000)?.quote).toBe("😀".repeat(1000));
    expect(quoteAt("😀".repeat(1001), 0, 2002)).toBeNull();
    expect(quoteAt(" \n ", 0, 3)).toBeNull();
  });
});
