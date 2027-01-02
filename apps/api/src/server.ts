import { createServer, type IncomingMessage, type Server } from "node:http";
import { ReadableStream } from "node:stream/web";
import type { RequestHandler } from "@niho-finance/api";

/** `packages/api` behind node:http. Serves health, API operations and calendar subscriptions. */
export function createApiServer(handle: RequestHandler, sourceOf: SourceOf): Server {
  const server = createServer((req, res) => {
    void (async () => {
      const response = await answer(req);
      // A connection that is kept open would hold up the stop.
      if (!server.listening) res.setHeader("Connection", "close");
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      // The rest of a body that was too large: dropped, so that the caller can read the answer.
      req.resume();
    })();
  });
  server.requestTimeout = 60_000;
  return server;

  async function answer(req: IncomingMessage): Promise<Response> {
    const request = toRequest(req);
    if (!request) return new Response(null, { status: 404 });
    const { pathname } = new URL(request.url);
    if (pathname === "/api/health" && request.method === "GET") return Response.json({ ok: true });
    return handle(request, sourceOf(req));
  }
}

export type SourceOf = (req: IncomingMessage) => string;

export const socketAddress: SourceOf = (req) => req.socket.remoteAddress ?? "";

/** Use the last X-Forwarded-For address for direct requests to run.app; revisit this if a load balancer is added. */
export const forwardedAddress: SourceOf = (req) =>
  String(req.headers["x-forwarded-for"] ?? "")
    .split(",")
    .at(-1)
    ?.trim() || socketAddress(req);

/** `null` for what `Request` does not take (a broken URL, TRACE, …). */
function toRequest(req: IncomingMessage): Request | null {
  const method = req.method ?? "GET";
  const path = req.url?.split("?")[0] ?? "/";
  if (path.includes("\\") || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path)) return null;
  const hasBody = method !== "GET" && method !== "HEAD";
  try {
    return new Request(new URL(`http://localhost${req.url ?? "/"}`), {
      method,
      headers: Object.entries(req.headers).flatMap(([name, value]): [string, string][] =>
        value === undefined ? [] : [[name, Array.isArray(value) ? value.join(", ") : value]],
      ),
      ...(hasBody && {
        // Stopping in the middle must leave the socket open for the answer.
        body: ReadableStream.from(req.iterator({ destroyOnReturn: false })),
        duplex: "half",
      }),
    });
  } catch {
    return null;
  }
}
