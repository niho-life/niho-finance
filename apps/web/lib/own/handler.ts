import { ApiError, readJsonObject, runUserOperation, toApiError } from "@niho-finance/api";
import { getPrismaClient, todayInJapan } from "@niho-finance/db";
import { ownSql } from "@niho-finance/db/own";
import { authorize, currentUser, ForbiddenError } from "../authz";
import { assertSameOrigin } from "../documents/origin";
import { appEnv } from "../env";
import { logEvent } from "../log";
import own from "@/.own/server";
import type { Declaration } from "./server";
import { valuesFor } from "./values";
import { allowed } from "./access";
import { ownDenial, problem } from "./problem";
import type { Finance, OwnApi, OperationName, OperationOutput } from "./server";

function requestInput(request: Request) {
  const url = new URL(request.url);
  const query = Array.from(url.searchParams);
  if (request.method === "GET") {
    if (new Set(query.map(([name]) => name)).size !== query.length)
      throw new ApiError("invalid_request", "重複する項目があります");
    return Object.fromEntries(query);
  }
  const origin = request.headers.get("origin");
  const configured = appEnv().NIHO_FINANCE_APP_URL;
  try {
    assertSameOrigin(request);
    if (origin && origin !== new URL(configured ?? request.url).origin) throw new Error();
  } catch {
    throw new ForbiddenError("unregistered");
  }
  if (query.length) throw new ApiError("invalid_request", "本文に入力してください");
  return readJsonObject(request, 1);
}

async function execute(request: Request, api: OwnApi, signal: AbortSignal) {
  const user = await currentUser();
  if (user.state === "unregistered" || user.payrollOnly) throw new ForbiddenError("unregistered");
  const access = api.access ?? "owner";
  if (!allowed(user, access)) throw new ForbiddenError("unregistered");
  await authorize(access, { registerFirstOwner: false });
  signal.throwIfAborted();
  const raw = await requestInput(request);
  const parsed = await api.input.safeParseAsync(raw).catch(() => {
    throw new Error("Invalid own schema");
  });
  if (!parsed.success) throw new ApiError("invalid_request", "入力を確かめてください");
  signal.throwIfAborted();
  const db = getPrismaClient();
  if (request.method !== "GET" && user.state === "first_owner") await authorize(access);
  const id =
    user.id ??
    (await db.user.findUnique({ where: { email: user.email }, select: { id: true } }))?.id;
  if (!id) throw new ForbiddenError("unregistered");
  const finance: Finance = {
    user: { id, name: user.name, role: user.role },
    today: () => todayInJapan(),
    call: async <Name extends OperationName>(
      name: Name,
      input: unknown,
      options?: { key: string },
    ) => {
      signal.throwIfAborted();
      try {
        return (await runUserOperation(db, user, name, input, options?.key ?? null, signal))
          .body as OperationOutput<Name>;
      } catch (error) {
        throw toApiError(error) ?? error;
      }
    },
    sql: ownSql(signal),
    values: valuesFor(db, (own as Partial<Declaration>).items ?? {}, user, signal),
  };
  signal.throwIfAborted();
  try {
    const body = await api.run(
      finance,
      parsed.data,
      request.headers.get("Idempotency-Key") ?? undefined,
    );
    return Response.json(body, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw error instanceof TypeError ? new TypeError() : new Error();
  }
}

export async function handleOwn(request: Request, apis: readonly OwnApi[]) {
  const path = new URL(request.url).pathname.slice("/api/own".length);
  const routes = apis.filter((api) => api.path === path);
  if (!routes.length) return problem(new ApiError("not_found", "この API はありません"));
  const api = routes.find((item) => item.method === request.method);
  if (!api)
    return problem(
      new ApiError(
        "invalid_request",
        "この方法は使えません",
        {},
        { Allow: routes.map((item) => item.method).join(", ") },
      ),
      405,
    );
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Timeout"));
      }, 15000);
    });
    return await Promise.race([execute(request, api, controller.signal), deadline]);
  } catch (error) {
    if (error instanceof ForbiddenError) return ownDenial(403);
    if (error instanceof ApiError) return problem(error);
    logEvent("ERROR", "own.failed", {
      operation: api.method + " " + api.path,
      kind: controller.signal.aborted
        ? "Timeout"
        : error instanceof TypeError
          ? "TypeError"
          : error instanceof Error
            ? "Error"
            : typeof error,
    });
    return problem(
      new ApiError("internal_error", "処理できませんでした。時間をおいてもう一度試してください"),
    );
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
