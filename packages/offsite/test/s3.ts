import { createHash } from "node:crypto";
import {
  createServer,
  request as http,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { duplexPair, Readable } from "node:stream";
import { expect } from "vitest";

export function s3(mode: "locked" | "overwrite" | "conflict" | "abortDenied" = "locked") {
  const objects = new Map<string, Buffer>();
  const calls: string[] = [];
  const parts: Buffer[] = [];
  const mock = {
    objects,
    calls,
    parts,
    status: 200,
    failPart: false,
    failCompletion: false,
    probeStatus: 200,
    listable: false,
    lost: "",
    modified: new Map<string, string>(),
  };
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, "http://localhost");
    const key = url.pathname.slice("/store/".length);
    const query = url.searchParams;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const data = Buffer.concat(chunks);
    calls.push(req.method + " " + key + url.search);
    if (
      !req.headers.authorization ||
      Object.keys(req.headers).some((k) => k.startsWith("x-amz-object-lock-")) ||
      (data.length &&
        req.headers["content-md5"] !== createHash("md5").update(data).digest("base64")) ||
      (data.length &&
        req.headers["x-amz-content-sha256"] !== createHash("sha256").update(data).digest("hex"))
    ) {
      res.writeHead(400).end();
      return;
    }
    if (mock.status !== 200) {
      res.writeHead(mock.status, { location: "https://example.com/" }).end("private response");
    } else if (mock.probeStatus !== 200 && (req.method === "DELETE" || objects.has(key))) {
      res.writeHead(mock.probeStatus).end();
    } else if (query.has("uploads")) {
      parts.length = 0;
      res.end("<UploadId>one+two</UploadId>");
    } else if (query.has("partNumber")) {
      if (mock.failPart) return void res.writeHead(500).end();
      parts.push(data);
      res.setHeader("ETag", '"part' + parts.length + '"');
      res.end();
    } else if (req.method === "DELETE") {
      if (mode !== "overwrite") return void res.writeHead(403).end();
      objects.delete(key);
      res.end();
    } else if (req.method === "POST") {
      if (mock.failCompletion) return void res.end(" \n<Error>private response</Error>");
      if (!data.toString().includes('<ETag>"part2"</ETag>')) return void res.writeHead(400).end();
      objects.set(key, Buffer.concat(parts));
      res.end("<CompleteMultipartUploadResult/>");
    } else if (req.method === "PUT") {
      if (mode === "conflict" && objects.has(key)) return void res.writeHead(409).end();
      if (mode === "locked") res.setHeader("x-amz-version-id", "one+two");
      objects.set(key, data);
      if (mock.lost && key.includes(mock.lost)) {
        mock.lost = "";
        return void res.destroy();
      }
      res.end();
    } else if (query.has("max-keys") && !mock.listable) {
      res.writeHead(403).end();
    } else if (query.get("list-type") === "2") {
      const keys = [...objects.keys()].filter((k) => k.startsWith(query.get("prefix")!));
      const next = query.get("continuation-token") === "next+page";
      const page = next ? keys.slice(1) : keys.slice(0, 1);
      res.end(
        "<ListBucketResult>" +
          page
            .map(
              (k) =>
                "<Contents><Key>" +
                k +
                "</Key><LastModified>" +
                (mock.modified.get(k) ?? "2027-01-02T00:00:00Z") +
                "</LastModified></Contents>",
            )
            .join("") +
          (next
            ? ""
            : "<IsTruncated>true</IsTruncated><NextContinuationToken>next+page</NextContinuationToken>") +
          "</ListBucketResult>",
      );
    } else if (objects.has(key)) {
      res.end(objects.get(key));
    } else res.writeHead(404).end();
  }
  const server = createServer((req, res) => {
    void handle(req, res).catch(() => res.writeHead(500).end());
  });
  const request: typeof fetch = async (input) => {
    if (!(input instanceof Request)) throw new Error();
    expect(input.redirect).toBe("error");
    expect(input.url.startsWith("https://example.com/store")).toBe(true);
    const url = new URL(input.url);
    const body = input.body ? Buffer.from(await input.arrayBuffer()) : undefined;
    return new Promise<Response>((resolve, reject) => {
      const req = http(
        {
          path: url.pathname + url.search,
          method: input.method,
          headers: Object.fromEntries(input.headers),
          signal: input.signal,
          createConnection() {
            const [client, socket] = duplexPair();
            socket.on("close", () => client.destroy());
            server.emit("connection", socket);
            return client;
          },
        },
        (res) => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(res.headers))
            if (typeof value === "string") headers.set(key, value);
          resolve(
            new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, {
              status: res.statusCode,
              headers,
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  };
  return Object.assign(mock, { request, close: () => server.close() });
}
