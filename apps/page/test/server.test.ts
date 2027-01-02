import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { Readable } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import { createPageHandler } from "../src/server";
import { readEnv } from "../src/env";
import type { Page } from "../src/html";

const token = "a".repeat(43);
const page: Page = {
  content: {
    issuer: '架空<script>"&',
    address: "架空県",
    logo: null,
    number: "INV-1",
    title: "資料 '</title><script>",
    recipient: "架空商店",
    issueDate: "2027-01-01",
    dueDate: "2027-01-31",
    paidOn: null,
    total: "12000",
    balance: "12000",
    bank: "架空銀行",
    cardUrl: 'https://pay.example.invalid/"test',
    status: "unpaid",
    hasReceipt: false,
  },
  copied_at: new Date("2027-01-31T01:05:00Z"),
  invoice_pdf: true,
  receipt_pdf: false,
  request_state: null,
};
const url = "/i/" + token;
const log = vi.fn();
const query = vi.fn<(sql: string, values: unknown[]) => Promise<{ rows: unknown[] }>>();
let handle: ReturnType<typeof createPageHandler>;
beforeEach(() => {
  log.mockReset();
  query.mockReset().mockResolvedValue({ rows: [] });
  handle = createPageHandler({ query: query as unknown as Pool["query"] }, log);
});
async function fetch(
  path: string,
  options: { method?: string; body?: string; headers?: Record<string, string> } = {},
) {
  const { method = "GET", body = "", headers = {} } = options;
  const stream = Readable.from([Buffer.from(body)]);
  const result = await handle(Object.assign(stream, { url: path, method, headers }), "test");
  return new Response(
    typeof result.body === "string" ? result.body : new Uint8Array(result.body),
    result,
  );
}
const post = (body: string) =>
  fetch(url + "/receipt", {
    method: "POST",
    body,
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });

it("only starts with the restricted database login", () => {
  expect(() => readEnv({ DATABASE_URL: "postgresql://other@localhost/niho_finance" })).toThrow();
  expect(
    readEnv({ DATABASE_URL: "postgresql://niho_finance_page@localhost/niho_finance" }).port,
  ).toBe(8080);
});

it("escapes the page, hashes the style and sends the same security headers on every route", async () => {
  query.mockResolvedValueOnce({ rows: [page] });
  const response = await fetch(url);
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain("架空&lt;script&gt;&quot;&amp;");
  expect(body).toContain("&#39;&lt;/title&gt;&lt;script&gt;");
  expect(body).not.toContain("<script>");
  expect(body).toContain('お支払い期限 <span class="date">2027年1月31日</span>');
  expect(body).toContain("2027年1月31日 10:05 時点");
  expect(body).toContain("カードで支払う");
  expect(body).toContain("お振込先");
  expect(body).toContain("請求書を開く");
  const css = body.match(/<style>([^]*?)<\/style>/)![1]!;
  const hash = createHash("sha256").update(css).digest("base64");
  const csp = response.headers.get("content-security-policy");
  expect(csp).toContain(`style-src 'sha256-${hash}'`);
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("form-action 'self'");
  expect(query.mock.calls[0]![1]).toEqual([createHash("sha256").update(token).digest()]);
  const health = await fetch("/api/health");
  expect(health.status).toBe(200);
  for (const res of [response, health, await fetch(url)]) {
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe(csp);
  }
});

it("limits actions to the current payment and receipt state", async () => {
  const render = async (status: Page["content"]["status"], extra: Partial<Page> = {}) => {
    query.mockResolvedValueOnce({
      rows: [{ ...page, content: { ...page.content, status }, ...extra }],
    });
    return (await fetch(url)).text();
  };
  const partial = await render("partial");
  expect(partial).toContain("一部入金済み");
  expect(partial).not.toContain("カードで支払う");
  const paid = await render("paid");
  expect(paid).toContain("領収書を発行");
  expect(paid).not.toContain("お振込先");
  expect(await render("paid", { receipt_pdf: true })).toContain("領収書を開く");
  expect(await render("paid", { request_state: "pending" })).toContain("5 分ほど");
  expect(await render("paid", { request_state: "failed" })).toContain(
    "発行元へお問い合わせください",
  );
  const invalid = await render("void");
  expect(invalid).toContain("この請求書は無効です");
  expect(invalid).not.toMatch(/<a |<form /);
});

it("serves just the two requested PDFs and accepts only a single optional name", async () => {
  const pdf = Buffer.from("%PDF-example");
  for (const kind of ["invoice", "receipt"]) {
    query.mockResolvedValueOnce({ rows: [{ pdf }] });
    const response = await fetch(url + "/" + kind + ".pdf");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(pdf);
    expect(query.mock.lastCall![1][1]).toBe(kind);
  }
  query.mockResolvedValue({ rows: [{ accepted: true }] });
  const requested = await post("contact=+架空担当+");
  expect(requested.status).toBe(303);
  expect(requested.headers.get("location")).toBe(url);
  expect(query.mock.lastCall![1][1]).toBe("架空担当");
  expect((await post("")).status).toBe(303);
  expect((await post("contact=" + "字".repeat(50))).status).toBe(303);
  // Pressed twice: nothing is added, and the page still shows the state.
  query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [page] });
  expect((await post("")).headers.get("location")).toBe(url);
  query.mockClear();
  for (const body of [
    "contact=" + "字".repeat(51),
    "contact=%0A",
    "contact=%00",
    "contact=%7F",
    "contact=a&contact=b",
    "amount=1",
    "contact=x&proviso=x",
    "contact=" + " ".repeat(2041),
  ]) {
    expect((await post(body)).status).toBe(404);
  }
  expect(query).not.toHaveBeenCalled();
  expect(JSON.stringify(log.mock.calls)).not.toContain("架空担当");
});

it("uses one 404 response for every unavailable route and limits a source after 20 failures", async () => {
  const missing = await fetch(url);
  const text = await missing.text();
  expect(text).toContain("このページは開けません。請求書の発行元へお問い合わせください");
  const urls = [
    url + "/receipt",
    url + "/other",
    url + "?x=1",
    url.slice(0, -1),
    url + "/invoice.pdf",
  ];
  for (const target of urls) {
    const res = await fetch(target);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(text);
    expect(res.headers.get("content-security-policy")).toBe(
      missing.headers.get("content-security-policy"),
    );
  }
  for (const method of ["HEAD", "PUT", "PATCH", "DELETE", "POST", "OPTIONS"]) {
    expect((await fetch(url, { method })).status).toBe(404);
  }
  for (let i = 12; i < 20; i++) expect((await fetch(url)).status).toBe(404);
  expect((await fetch(url)).status).toBe(429);
});

it("keeps request details and database errors out of responses and logs", async () => {
  query.mockRejectedValue(new Error(token + "架空担当"));
  for (const response of [await fetch(url), await post("contact=架空担当")]) {
    expect(response.status).toBe(503);
    expect(await response.text()).not.toMatch(new RegExp(token + "|架空担当"));
  }
  expect(log.mock.calls).toHaveLength(2);
  for (const [entry] of log.mock.calls)
    expect(entry).toStrictEqual({ status: 503, ms: expect.any(Number) as number });
});
