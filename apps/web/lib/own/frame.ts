import { requestKey } from "./protocol";
import { z } from "zod";
import type { Route } from "./contract";
import type { Destination } from "./web";

const path = z
  .string()
  .max(4096)
  .regex(/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/);
const method = { type: z.literal("api"), number: z.int().min(1) };
const message = z.union([
  z.strictObject({
    ...method,
    method: z.literal("GET"),
    path: z
      .string()
      .max(4096)
      .regex(/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*(?:\?[a-zA-Z0-9_.%+&=*-]+)?$/),
  }),
  z.strictObject({
    ...method,
    method: z.literal("POST"),
    path,
    input: z.json(),
    key: requestKey,
  }),
  z.strictObject({
    type: z.literal("open"),
    to: z.enum(["partner", "invoice", "payable", "entry", "own"]),
    id: z.string().max(200),
  }),
  z.strictObject({ type: z.literal("height"), height: z.int().min(0).max(1000000) }),
]);
export function parseMessage(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 1048576 ||
    new TextEncoder().encode(value).length > 1048576
  )
    throw new Error();
  return message.parse(JSON.parse(value));
}
export function height(value: number) {
  return Math.min(1600, Math.max(80, value));
}
export function destination({ to, id }: Destination, pages: string[]) {
  if (to === "own") {
    const route = path.parse("/" + id);
    if (!pages.includes(route)) throw new Error();
    return "/own" + route;
  }
  if (!/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id)) throw new Error();
  const routes = {
    partner: "/settings/partners/",
    invoice: "/invoices/",
    payable: "/payables/",
    entry: "/entries/",
  };
  return routes[to] + id;
}
type Api = Extract<z.infer<typeof message>, { type: "api" }>;
export async function callApi(
  call: Api,
  routes: Pick<Route, "method" | "path">[],
  hash: string,
  signal: AbortSignal,
) {
  if (
    !routes.some((route) => route.method === call.method && route.path === call.path.split("?")[0])
  )
    throw new Error();
  const headers = new Headers({ "X-Own-Release": hash });
  if (call.method === "POST") {
    headers.set("Content-Type", "application/json");
    headers.set("Idempotency-Key", call.key);
  }
  const answer = (status: number, body: unknown, notice?: string) => ({
    reply: { number: call.number, status, body },
    notice,
  });
  const refuse = (status: number, notice: string) => answer(status, { detail: notice }, notice);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch("/api/own" + call.path, {
      method: call.method,
      headers,
      signal: AbortSignal.any([signal, controller.signal]),
      redirect: "manual",
      cache: "no-store",
      ...(call.method === "POST" && { body: JSON.stringify(call.input) }),
    });
    // The entrances answer an expired sign-in with 401 or with a redirect to another site.
    if (response.status === 401 || response.type === "opaqueredirect")
      return refuse(401, "ログインし直してください");
    if (response.status === 409 && response.headers.get("X-Own-Release") === "changed")
      return refuse(409, "新しい版に切り替わりました。再読み込みすると、入力中の内容は消えます");
    const body: unknown = await response.json().catch(() => undefined);
    // A success that was not read to its end is no success. The same key tells it on the next try.
    return body === undefined
      ? answer(response.ok ? 0 : response.status, null)
      : answer(response.status, body);
  } catch {
    return answer(0, null);
  } finally {
    clearTimeout(timer);
  }
}
