import { describe, expect, it } from "vitest";
import { htmlToText, mailText } from "../lib/evidence-mail/text";

const row = (label: string, value: string) => `
                    <tr>
                      <td align="left">
                        <span style="font-size:14px">${label}</span>
                      </td>
                      <td align="right">
                        <span>${value}</span>
                      </td>
                    </tr>`;

describe("the text of a receipt mail", () => {
  it("keeps the total of a long, indented HTML mail within the first lines", () => {
    const html = `<!doctype html><html><head><title>領収書</title><style>td { color: #333 }</style></head>
      <body><div style="display:none">前書き${"&nbsp;&zwnj;".repeat(300)}</div><!-- 広告 -->
      <table>${row("架空アプリ合同会社", "")}${row("&nbsp;", "&nbsp;").repeat(60)}
      ${row("合計（税込）", "&#165;12,980")}${row("登録番号", "T0000000000000")}</table>
      <script>track("9,999")</script></body></html>`;
    const text = htmlToText(html);
    expect(html.length).toBeGreaterThan(12_000);
    expect(text).toBe("架空アプリ合同会社\n合計（税込） ¥12,980\n登録番号 T0000000000000");
  });

  it("decodes entities and separates cells, blocks and line breaks", () => {
    expect(
      htmlToText(
        "<p>A &amp; B&#8217;s plan</p><table><td>Total</td><td>US$&#x31;10.00</td></table>",
      ),
    ).toBe("A & B’s plan\nTotal US$110.00");
    expect(htmlToText("一行目<br>二行目<div>三行目</div>")).toBe("一行目\n二行目\n三行目");
  });

  it("does not depend on the nesting depth", () => {
    expect(htmlToText(`${"<div>".repeat(20_000)}合計 1,200円`)).toBe("合計 1,200円");
  });

  it("reads the HTML when the plain part only points to it", () => {
    const html = "<p>お支払い金額 1,200円</p>";
    expect(mailText({ text: "HTML 形式のメールです。", html })).toBe("お支払い金額 1,200円");
    expect(mailText({ text: "合計 ¥1,200\r\n\r\n\r\n\r\n架空商店", html })).toBe(
      "合計 ¥1,200\n\n架空商店",
    );
    expect(mailText({ text: "お知らせです。", html: "<p>原本はサイトで確認</p>" })).toBe(
      "お知らせです。",
    );
    expect(mailText({ html })).toBe("お支払い金額 1,200円");
    expect(mailText({ text: "請求書を添付します。" })).toBe("請求書を添付します。");
    expect(mailText({})).toBe("");
  });
});
