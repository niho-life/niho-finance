import { ApiError, readJsonObject } from "@niho-finance/api";
import { getPrismaClient } from "@niho-finance/db";
import { release, enableOwn, ownApproval } from "./declaration";

import type { Route } from "./contract";
import { OwnPaused } from "./exchange";
import { requestKey, type Run } from "./protocol";
import { authorize, currentUser, ForbiddenError } from "../authz";
import { assertSameOrigin } from "../documents/origin";
import { appEnv } from "../env";
import { logEvent } from "../log";
import { allowed } from "./access";
import { ownDenial, problem } from "./problem";
function requestInput(request: Request) {
  const url = new URL(request.url);
  if (Buffer.byteLength(url.search) > 1024 * 1024)
    throw new ApiError("payload_too_large", "入力は 1 MB までにしてください");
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

async function prepare(request: Request, api: Route, deadline: number) {
  const user = await currentUser();
  if (user.state === "unregistered" || user.payrollOnly) throw new ForbiddenError("unregistered");
  const access = api.access ?? "owner";
  if (!allowed(user, access)) throw new ForbiddenError("unregistered");
  await authorize(access, { registerFirstOwner: false });
  const own = release();
  if (!own || !own.manifest.api.includes(api)) return null;
  const key = request.method === "GET" ? null : request.headers.get("Idempotency-Key");
  if (request.method !== "GET" && !requestKey.safeParse(key).success)
    throw new ApiError("invalid_request", "キーを確認してください");
  const db = getPrismaClient();
  const approved = await ownApproval(db, own.hash);
  if (approved === null) return null;
  if (!approved) throw new ApiError("insufficient_scope", "管理者の承認を待っています");
  enableOwn(own.hash);
  const input = (await requestInput(request)) as Run["input"];
  if (Date.now() >= deadline) throw new Error();
  if (request.method !== "GET" && user.state === "first_owner") await authorize(access);
  const id =
    user.id ??
    (await db.user.findUnique({ where: { email: user.email }, select: { id: true } }))?.id;
  if (!id) throw new ForbiddenError("unregistered");
  return { own, db, input, user, id, key };
}
function changed() {
  return new Response(null, {
    status: 409,
    headers: { "X-Own-Release": "changed", "Cache-Control": "no-store" },
  });
}
export async function handleOwn(request: Request) {
  const deadline = Date.now() + 15000;
  const current = release();
  const expected = request.headers.get("X-Own-Release");
  if (expected && current?.hash !== expected) return changed();
  const apis = current?.manifest.api ?? [];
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
  let timer: ReturnType<typeof setTimeout> | undefined;
  let prepared = false;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), Math.max(0, deadline - Date.now()));
    });
    const ready = await Promise.race([prepare(request, api, deadline), timeout]);
    clearTimeout(timer);
    if (!ready) return changed();
    const { own, db, input, user, id, key } = ready;
    const { runOwn } = await import("./runtime");
    prepared = true;
    const body = await runOwn(
      db,
      own,
      api.method + " " + api.path,
      input,
      api.allow,
      {
        kind: "api",
        user,
        identity: { id, name: user.name, role: user.role },
        key,
      },
      deadline,
    );
    return Response.json(body, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof OwnPaused && error.message === "release") return changed();
    if (error instanceof ForbiddenError) return ownDenial(403);
    if (error instanceof ApiError) return problem(error);
    // `executeOwn` logs its own failures.
    if (!prepared)
      logEvent("ERROR", "own.failed", {
        operation: api.method + " " + api.path,
        kind: error instanceof Error && error.message === "timeout" ? "timeout" : "error",
      });
    return problem(
      new ApiError("internal_error", "処理できませんでした。時間をおいてもう一度試してください"),
    );
  } finally {
    clearTimeout(timer);
  }
}
