import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { Readable } from "node:stream";
import type { Pool } from "pg";
import { csp, html, notice, type Page } from "./html";

const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": csp,
};
const page = "text/html; charset=utf-8";
const missing = notice("このページは開けません。請求書の発行元へお問い合わせください");
const busy = notice("しばらくお待ちください");
const limit = 2048;

type Request = Readable & Pick<IncomingMessage, "method" | "headers" | "url">;

async function contact(req: Request) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded") return;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const bytes of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(bytes)) return;
    size += bytes.length;
    if (size > limit) return;
    chunks.push(bytes);
  }
  const fields = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
  if (fields.size > 1 || (fields.size && !fields.has("contact"))) return;
  const raw = fields.get("contact") ?? "";
  if (/[\p{Cc}\u2028\u2029]/u.test(raw) || [...raw.trim()].length > 50) return;
  return raw.trim();
}

async function answer(db: Pick<Pool, "query">, req: Request) {
  if (req.method === "GET" && req.url === "/api/health")
    return { body: '{"ok":true}', type: "application/json" };
  const match = /^\/i\/([\w-]{43})(?:\/(invoice\.pdf|receipt\.pdf|receipt))?$/.exec(req.url ?? "");
  if (!match) return;
  const [, token, action] = match;
  const path = "/i/" + token;
  const hash = createHash("sha256").update(token!).digest();
  const open = async () =>
    (await db.query<Page>("SELECT * FROM public.invoice_page_open($1)", [hash])).rows[0];
  if (req.method === "GET" && !action) {
    const row = await open();
    if (row) return { body: html(path, row), type: page };
  }
  if (req.method === "GET" && action?.endsWith(".pdf")) {
    const { rows } = await db.query<{ pdf: Buffer }>(
      "SELECT * FROM public.invoice_page_file($1,$2)",
      [hash, action.slice(0, -4)],
    );
    if (rows[0]) return { body: rows[0].pdf, type: "application/pdf" };
  }
  if (req.method === "POST" && action === "receipt") {
    const name = await contact(req);
    if (name === undefined) return;
    const result = await db.query("SELECT * FROM public.invoice_page_request_receipt($1,$2)", [
      hash,
      name,
    ]);
    // The button pressed twice, or a receipt issued meanwhile: the page shows the state either way.
    if (result.rows.length || (await open())) return { body: "", type: page, location: path };
  }
  return undefined;
}

type Log = (entry: { status: number; ms: number }) => void;
export function createPageHandler(db: Pick<Pool, "query">, log: Log) {
  const failures = new Map<string, number[]>();
  let sweep = 0;
  return async (req: Request, source: string) => {
    const start = Date.now();
    if (start >= sweep) {
      for (const [key, times] of failures) if (times.at(-1)! <= start - 60000) failures.delete(key);
      sweep = start + 60000;
    }
    const recent = (failures.get(source) ?? []).filter((t) => start - t < 60000);
    let status = 404;
    let body: string | Buffer = missing;
    let type = page;
    let location: string | undefined;
    try {
      if (recent.length >= 20 && req.url !== "/api/health") {
        status = 429;
        body = busy;
      } else {
        const result = await answer(db, req);
        if (result) {
          ({ body, type, location } = { location: undefined, ...result });
          status = location ? 303 : 200;
        } else {
          const times = (failures.get(source) ?? []).filter((t) => Date.now() - t < 60000);
          if (times.length >= 20) {
            status = 429;
            body = busy;
          } else {
            times.push(Date.now());
            failures.set(source, times);
          }
        }
      }
    } catch {
      status = 503;
      body = notice("しばらくしてからもう一度お試しください");
    }
    log({ status, ms: Date.now() - start });
    return {
      status,
      headers: { ...headers, "Content-Type": type, ...(location && { Location: location }) },
      body,
    };
  };
}

export function createPageServer(db: Pick<Pool, "query">, onCloudRun: boolean, log: Log) {
  const handle = createPageHandler(db, log);
  const server = createServer((req, res) => {
    const remote = req.socket.remoteAddress ?? "";
    const source = onCloudRun
      ? String(req.headers["x-forwarded-for"] ?? "")
          .split(",")
          .at(-1)
          ?.trim() || remote
      : remote;
    void handle(req, source).then((result) => {
      req.resume();
      res.writeHead(result.status, result.headers);
      res.end(result.body);
    });
  });
  server.requestTimeout = 60000;
  return server;
}
