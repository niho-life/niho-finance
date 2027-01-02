import { createHash } from "node:crypto";
import type { InvoicePageContent } from "../../../packages/db/src/invoice-page-content";

export interface Page {
  content: InvoicePageContent;
  copied_at: Date;
  invoice_pdf: boolean;
  receipt_pdf: boolean;
  request_state: "pending" | "issued" | "failed" | null;
}

const style = `
*{box-sizing:border-box}
body{margin:0;background:#f5f6f8;color:#202b38;font:16px/1.7 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:38rem;margin:auto;padding:1.25rem}
header,section{background:white;padding:1.25rem;border-radius:.6rem;margin:1rem 0}
h1,h2{font-size:1.2rem;margin:0 0 .6rem}
img{max-width:100%;max-height:4rem}
p{margin:.5rem 0}
small,footer{color:#505c69}
strong{font-size:1.5rem;font-variant-numeric:tabular-nums}
input,button,a{display:block;font:inherit;width:100%;padding:.65rem;border:1px solid #647687;border-radius:.4rem}
button,a{margin:.8rem 0;text-align:center;text-decoration:none;cursor:pointer;background:white;color:#174969}
button,.main{background:#174969;color:white}
.lines{white-space:pre-line}
.date{white-space:nowrap}
`;
const hash = createHash("sha256").update(style).digest("base64");
export const csp = `default-src 'none'; style-src 'sha256-${hash}'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
const escape = (value: string | null) =>
  (value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const date = (value: string | null) =>
  value
    ? `<span class="date">${escape(value.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, "$1年$2月$3日"))}</span>`
    : "";
const money = (value: string) => escape(BigInt(value).toLocaleString("ja-JP")) + " 円";
const time = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "long",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const document = (body: string) =>
  `<!doctype html><html lang="ja"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>請求書</title>
    <style>${style}</style></head><body><main>${body}</main></body></html>`;

export const notice = (text: string) => document(`<section><p>${escape(text)}</p></section>`);

export function html(path: string, page: Page) {
  path = escape(path);
  const { content: c } = page;
  const paid = c.status === "paid";
  const invalid = c.status === "void";
  const heading = invalid
    ? "この請求書は無効です"
    : paid
      ? "お支払いを確認しました"
      : c.status === "partial"
        ? "一部入金済み"
        : c.dueDate
          ? "お支払い期限 " + date(c.dueDate)
          : "未入金";
  const logo =
    c.logo && /^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(c.logo)
      ? `<img src="${escape(c.logo)}" alt="">`
      : "";
  const card =
    c.status === "unpaid" && c.cardUrl?.startsWith("https://")
      ? `<a class="main" href="${escape(c.cardUrl)}">カードで支払う</a>`
      : "";
  const receipt = page.receipt_pdf
    ? `<a class="main" href="${path}/receipt.pdf">領収書を開く</a>`
    : page.request_state === "failed" || (page.request_state === "issued" && !c.hasReceipt)
      ? "<p>領収書を準備しています。発行元へお問い合わせください</p>"
      : page.request_state || c.hasReceipt
        ? "<p>領収書を発行しています。5 分ほどで、このページに表示します</p>"
        : `<form method="post" action="${path}/receipt"><label>担当者名（任意、50 文字まで）
          <input name="contact" maxlength="50" autocomplete="off"></label><button>領収書を発行</button></form>`;
  return document(`<header>${logo}<h1>${escape(c.issuer)}</h1>
    <p>請求書 ${escape(c.number)}</p><p>発行日 ${date(c.issueDate)}</p>
    <p>${escape(c.recipient)}</p><p>${escape(c.title)}</p><p>合計 ${money(c.total)}</p></header>
    <section><h2>${heading}</h2>
    ${invalid ? "" : paid ? `<p>入金日 ${date(c.paidOn)}</p>` : `<p>残り <strong>${money(c.balance ?? c.total)}</strong></p>`}
    <small>${escape(time.format(page.copied_at))} 時点</small>
    ${
      invalid
        ? ""
        : ` ${page.invoice_pdf ? `<a href="${path}/invoice.pdf">請求書を開く</a>` : ""}
      ${paid ? receipt : card + (c.bank ? `<h2>お振込先</h2><p class="lines">${escape(c.bank)}</p>` : "")}`
    }
    </section><footer>お問い合わせ先 ${escape(c.issuer)} ${escape(c.address)}</footer>`);
}
