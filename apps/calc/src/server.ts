import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readInput } from "@niho-finance/parts/json";
import {
  inputSchema,
  internalError,
  runOperation,
  stackFrames,
  type Operation,
  type Part,
} from "@niho-finance/parts/operation";
import type { CalcKey } from "./env";

const LIMIT = 1_048_576;
const headers = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

export interface CalcRecord {
  severity: "INFO" | "ERROR";
  event: "calc";
  caller: string | null;
  operation: string | null;
  method: string;
  status: number;
  code?: string;
  version: string | null;
  ms: number;
  time: string;
  frames?: string[];
}

function callerOf(header: string | undefined, keys: readonly CalcKey[]) {
  const token = /^Bearer ([^\s]+)$/i.exec(header ?? "")?.[1];
  if (!token) return null;
  const hash = createHash("sha256").update(token).digest();
  let caller = null;
  for (const key of keys) {
    if (timingSafeEqual(hash, key.hash)) caller = key.name;
  }
  return caller;
}

function problem(code: string, message: string) {
  return { error: { code, message, errors: [] } };
}

export function createCalcServer({
  parts,
  keys,
  onAnswer,
}: {
  parts: readonly Part[];
  keys: readonly CalcKey[];
  onAnswer: (record: CalcRecord) => void;
}): Server {
  const routes = new Map<string, { part: Part; operation?: Operation }>();
  for (const part of parts) {
    const path = "/v1/" + part.name;
    routes.set(path, { part });
    for (const operation of part.operations)
      routes.set(path + "/" + operation.name, { part, operation });
  }

  const server = createServer(handle);
  server.on("checkContinue", handle);
  server.requestTimeout = 60_000;
  return server;

  function handle(req: IncomingMessage, res: ServerResponse) {
    const start = performance.now();
    const method = req.method ?? "";
    const health = req.url === "/health";
    const route = routes.get(req.url ?? "");
    const part = route?.part;
    const operation = route?.operation;
    let caller: string | null = null;
    let frames: string[] | undefined;
    // An interrupted request can emit an error even when its body was never opened.
    req.on("error", () => {});
    res.on("error", () => {});

    function send(status: number, body: object, code?: string) {
      const json = JSON.stringify(body);
      if (!server.listening || status >= 400 || !req.complete) res.setHeader("Connection", "close");
      if (!res.destroyed) {
        res.writeHead(status, headers);
        res.end(json);
      }
      onAnswer({
        severity: status >= 500 ? "ERROR" : "INFO",
        event: "calc",
        caller,
        operation:
          operation && part
            ? part.name + "/" + operation.name
            : (part?.name ?? (health ? "health" : null)),
        method,
        status,
        ...(code && { code }),
        version: part?.version ?? null,
        ms: Math.round(performance.now() - start),
        time: new Date().toISOString(),
        ...(frames && { frames }),
      });
    }

    function reject(status: number, code: string, message: string) {
      send(status, problem(code, message), code);
    }

    async function answer() {
      if (!health && !part) return reject(404, "NOT_FOUND", "経路がありません");
      const allow = operation ? "GET, POST" : "GET";
      if (method !== "GET" && !(method === "POST" && operation)) {
        res.setHeader("Allow", allow);
        return reject(405, "METHOD_NOT_ALLOWED", "この方法では呼び出せません");
      }
      if (part) {
        caller = callerOf(req.headers.authorization, keys);
        if (!caller) {
          res.setHeader("WWW-Authenticate", "Bearer");
          return reject(401, "UNAUTHORIZED", "キーを確かめてください");
        }
      }
      const tooLarge = () => reject(413, "TOO_LARGE", "本文は 1 MB までです");
      if (Number(req.headers["content-length"]) > LIMIT) return tooLarge();
      if (req.headers.expect) res.writeContinue();
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of req.iterator({
          destroyOnReturn: false,
        }) as AsyncIterable<Buffer>) {
          size += chunk.length;
          if (size > LIMIT) return tooLarge();
          if (method === "POST") chunks.push(chunk);
        }
      } catch {
        return reject(400, "INVALID_JSON", "本文を最後まで読み取れませんでした");
      }
      if (!part) return send(200, { ok: true });
      if (!operation) {
        return send(200, {
          part: part.name,
          version: part.version,
          title: part.title,
          operations: part.operations.map(({ name, title }) => ({ name, title })),
          periods: part.periods,
        });
      }
      if (method === "GET") return send(200, inputSchema(operation));
      const parsed = readInput(Buffer.concat(chunks));
      const output = "error" in parsed ? parsed : runOperation(part, operation.name, parsed.input);
      if ("error" in output) {
        const { code } = output.error;
        return send(code === "UNSUPPORTED_PERIOD" ? 422 : 400, output, code);
      }
      send(200, output);
    }

    void answer().catch((error: unknown) => {
      frames = stackFrames(error);
      send(500, internalError, internalError.error.code);
    });
  }
}
