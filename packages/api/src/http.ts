import { findIntegrationByKey, type Db, type IntegrationCaller } from "@niho-finance/db";
import { verifyAccessService, type AccessConfig } from "./access";
import { ApiError, safeFieldName, toApiError } from "./errors";
import { features } from "./features";
import { openApiDocument } from "./openapi";
import type { Operation, OperationGroup, PublicRoute } from "./operation";
import { OPERATION_GROUPS } from "./operations";
import { RateLimit } from "./rate-limit";
import { assertText, runOperation } from "./run";

export const API_BASE_PATH = "/api/v1";
const CALLS_PER_MINUTE = 120;
const WRONG_KEYS_PER_MINUTE = 20;

/** One answered request: everything that may be logged (27-platform §5.5). */
export interface RequestRecord {
  operation: string | null;
  status: number;
  ms: number;
  integrationId: string | null;
  /** Only for a 500: where it came from, without the message (it may have the input in it). */
  error?: { name: string; code?: string; at: string[] };
}

export interface RequestHandlerOptions {
  db: Db;
  access?: AccessConfig | false | undefined;
  onAnswer?: (record: RequestRecord) => void;
  now?: () => Date;
}

/** Answers a request from `source` (the caller's address). Never rejects. */
export type RequestHandler = (request: Request, source: string) => Promise<Response>;

interface Route {
  operation: Operation;
  pattern: RegExp;
}

const ROUTES: readonly Route[] = OPERATION_GROUPS.flatMap((group) => group.operations).map(
  (operation) => ({
    operation,
    pattern: new RegExp(
      `^${API_BASE_PATH}${operation.path.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)")}$`,
    ),
  }),
);

const registered: readonly (OperationGroup | PublicRoute)[] = features.flat();
const PUBLIC_ROUTES = registered.filter((item) => "open" in item);

export function createRequestHandler(options: RequestHandlerOptions): RequestHandler {
  const { db, access, onAnswer, now = () => new Date() } = options;
  const calls = new RateLimit(CALLS_PER_MINUTE);
  const wrongKeys = new RateLimit(WRONG_KEYS_PER_MINUTE);
  const publicRoutes = PUBLIC_ROUTES.map((route) => ({ ...route, read: route.open(db) }));

  function assertBelow(limit: RateLimit, key: string): void {
    const seconds = limit.retryAfter(key, now());
    if (seconds === null) return;
    throw new ApiError(
      "rate_limited",
      `要求が多すぎます。${seconds} 秒後にもう一度送ってください`,
      {},
      { "Retry-After": String(seconds) },
    );
  }

  function invalidKey() {
    return new ApiError(
      "invalid_key",
      "キーが正しくないか、使えなくなっています。設定 › 外部連携 で確かめてください",
      {},
      { "WWW-Authenticate": "Bearer" },
    );
  }

  async function authenticate(request: Request, source: string): Promise<IntegrationCaller> {
    assertBelow(wrongKeys, source);
    const key = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    const caller = key ? await findIntegrationByKey(db, key) : null;
    if (!caller) {
      wrongKeys.add(source);
      throw invalidKey();
    }
    assertBelow(calls, caller.integrationId);
    calls.add(caller.integrationId);
    return caller;
  }

  return async (request, source) => {
    const url = new URL(request.url);
    const startedAt = performance.now();
    const record: RequestRecord = { operation: null, status: 0, ms: 0, integrationId: null };
    const send = (status: number, body: string | null, headers: Record<string, string>) => {
      record.status = status;
      record.ms = Math.round(performance.now() - startedAt);
      onAnswer?.(record);
      return new Response(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
    };
    const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      body === null
        ? send(status, null, headers)
        : send(status, JSON.stringify(body), { "Content-Type": "application/json", ...headers });

    if (access === false) return answer(404, null);
    if (access) {
      try {
        await verifyAccessService(request.headers, access);
      } catch {
        const error = invalidKey();
        return answer(error.status, error.toProblem(), {
          "Content-Type": "application/problem+json",
          ...error.headers,
        });
      }
    }

    const open = publicRoutes.find(({ path }) => url.pathname.startsWith(path));
    if (open && (request.method === "GET" || request.method === "HEAD")) {
      record.operation = open.name;
      try {
        const { status, body = null, headers = {} } = await open.read(request, source, now());
        return send(status, body, headers);
      } catch (thrown) {
        record.error = describeError(thrown);
        return answer(500, null);
      }
    }

    if (url.pathname === `${API_BASE_PATH}/openapi.json` && request.method === "GET") {
      record.operation = "openapi";
      return answer(200, openApiDocument());
    }
    const matches = ROUTES.filter((route) => route.pattern.test(url.pathname));
    if (matches.length === 0) return answer(404, null);
    const route = matches.find(({ operation }) => operation.method === request.method);
    if (!route) {
      const allow = [...new Set(matches.map(({ operation }) => operation.method))].join(", ");
      return answer(405, null, { Allow: allow });
    }

    const { operation, pattern } = route;
    record.operation = operation.name;
    try {
      const caller = await authenticate(request, source);
      record.integrationId = caller.integrationId;
      const result = await runOperation(db, operation, {
        caller,
        readInput: () => readInput(request, url, pattern, operation),
        idempotencyKey: request.headers.get("idempotency-key"),
        now: now(),
      });
      return answer(
        result.status,
        result.body,
        result.replayed ? { "Idempotency-Replayed": "true" } : {},
      );
    } catch (thrown) {
      let error = toApiError(thrown);
      if (!error) {
        record.error = describeError(thrown);
        error = new ApiError(
          "internal_error",
          "処理できませんでした。時間をおいて、同じ Idempotency-Key でもう一度送ってください",
        );
      }
      return answer(error.status, error.toProblem(), {
        "Content-Type": "application/problem+json",
        ...error.headers,
      });
    }
  };
}

/** The values in the path, with the query (GET) or the body, as one object. */
async function readInput(
  request: Request,
  url: URL,
  pattern: RegExp,
  operation: Operation,
): Promise<Record<string, unknown>> {
  const input: [string, unknown][] = Object.entries(pattern.exec(url.pathname)?.groups ?? {}).map(
    ([name, value]) => [name, decodePathValue(name, value)],
  );
  const query = [...url.searchParams];
  if (operation.method === "GET") input.push(...query);
  // What is in the URL stays in access logs: a write takes its values from the body only.
  else if (query.length > 0) {
    assertText([...input, ...query]);
    throw refused(query.map(([name]) => name));
  } else input.push(...Object.entries(await readJsonObject(request, operation.bodyLimitMB ?? 1)));

  const names = input.map(([name]) => name);
  const repeated = names.filter((name, index) => names.indexOf(name) !== index);
  if (repeated.length > 0) {
    assertText(input);
    throw refused(repeated);
  }
  return Object.fromEntries(input);
}

function refused(names: readonly string[]): ApiError {
  return new ApiError("invalid_request", "入力を確かめてください", {
    errors: [...new Set(names)].map((field) => ({
      field: safeFieldName(field),
      message: "この項目はここでは受け取れません",
    })),
  });
}

function decodePathValue(field: string, value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ApiError("invalid_request", "URL を読めません", {
      errors: [{ field, message: "URL を読めません" }],
    });
  }
}

/** Node 22 passes the original token, before conversion to a double. Track the parent
 * of each object so a bad number in an array can be reported at e.g. lines.0.amount. */
export function parseJson(text: string): unknown {
  const parents = new WeakMap<object, { parent: object; key: string }>();
  const invalid: { parent: object; key: string }[] = [];
  const value: unknown = JSON.parse(
    text,
    function (this: object, key: string, item: unknown, context?: { source: string }) {
      if (
        typeof item === "number" &&
        (!Number.isSafeInteger(item) || !/^-?(0|[1-9][0-9]*)$/.test(context?.source ?? ""))
      )
        invalid.push({ parent: this, key });
      if (item && typeof item === "object") parents.set(item, { parent: this, key });
      return item;
    },
  );
  if (invalid.length) {
    const message = "数は安全な範囲の整数で入力してください";
    const errors = invalid.map((item) => {
      const path: string[] = [];
      for (let node: typeof item | undefined = item; node; node = parents.get(node.parent)) {
        if (node.key) path.push(safeFieldName(node.key));
      }
      return { field: path.reverse().join("."), message };
    });
    throw new ApiError("invalid_request", message, { errors });
  }
  return value;
}

export async function readJsonObject(request: Request, limitMB: number): Promise<object> {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    throw new ApiError("unsupported_media_type", "Content-Type を application/json にしてください");
  }
  const bytes = await readBytes(request, limitMB);
  let body: unknown;
  try {
    body = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("invalid_request", "本文を JSON（UTF-8）として読めません");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    assertText(body);
    throw new ApiError("invalid_request", "本文は JSON のオブジェクトにしてください");
  }
  return body;
}

async function readBytes(request: Request, limitMB: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (request.body) {
    for await (const chunk of request.body as AsyncIterable<Uint8Array>) {
      length += chunk.byteLength;
      if (length > limitMB * 1024 * 1024) {
        throw new ApiError("payload_too_large", `本文は ${limitMB} MB までにしてください`);
      }
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

function describeError(thrown: unknown): NonNullable<RequestRecord["error"]> {
  if (!(thrown instanceof Error)) return { name: typeof thrown, at: [] };
  const code = "code" in thrown && typeof thrown.code === "string" ? { code: thrown.code } : {};
  const at = (thrown.stack ?? "")
    .split("\n")
    .filter((line) => /^ {4}at .*:\d+:\d+\)?$/.test(line))
    .slice(0, 8)
    .map((line) => line.trim());
  return { name: thrown.name, ...code, at };
}
