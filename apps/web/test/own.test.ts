// Requires features: invoicing
import type * as OwnDeclaration from "../lib/own/declaration";
import { describe, it, expect, vi, beforeEach, afterEach, expectTypeOf } from "vitest";
import { OwnPaused } from "../lib/own/exchange";
import { GET, POST } from "../app/api/own/[...path]/route";
import { ApiError, type Finance, type OperationOutput } from "#finance/server";

import { type CurrentUser, proxyDecision } from "../lib/authz";
import { getPrismaClient, resolveUserAccess } from "@niho-finance/db";
import type * as Actor from "../lib/actor";
import type * as Db from "@niho-finance/db";
import { actor, ActorError } from "../lib/actor";

const run = vi.hoisted(() =>
  vi.fn(
    (
      _db: unknown,
      _own: unknown,
      name: string,
      input: { note?: unknown },
      _allow: unknown,
      context: { identity: unknown },
    ) => {
      if (name === "GET /notes") return Promise.resolve(context.identity);
      if (name === "GET /salary") return Promise.resolve({});
      if (typeof input.note !== "string")
        return Promise.reject(new ApiError("invalid_request", "入力を確かめてください"));
      return Promise.resolve(input);
    },
  ),
);
vi.mock("../lib/own/runtime", () => ({ runOwn: run }));
vi.mock("../lib/own/declaration", async (original) => {
  const api = [
    { method: "POST", path: "/notes", allow: [] },
    { method: "GET", path: "/notes", access: "viewer", allow: [] },
    { method: "GET", path: "/salary", access: "payroll", allow: [] },
  ];
  const own = { manifest: { api }, hash: "test" };
  return { ...(await original<typeof OwnDeclaration>()), release: () => own };
});
vi.mock("../lib/actor", async (original) => ({
  ...(await original<typeof Actor>()),
  actor: vi.fn(),
}));
vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<typeof Db>()),
  resolveUserAccess: vi.fn(),
  getPrismaClient: vi.fn(),
}));
const email = "owner@example.test";
const url = "https://example.test/api/own/";
function login(role: "owner" | "viewer" | "accountant", payrollAccess = false) {
  vi.mocked(resolveUserAccess).mockResolvedValue({
    state: "registered",
    payrollOnly: false,
    user: { id: "user-1", role, name: null, payrollAccess },
  } as unknown as Awaited<ReturnType<typeof resolveUserAccess>>);
}
function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request(url + "notes", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": "retry", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(actor).mockResolvedValue(email);
  vi.mocked(getPrismaClient).mockReturnValue({
    ownRelease: { findFirst: vi.fn().mockResolvedValue({ approvedAt: new Date() }) },
  } as unknown as ReturnType<typeof getPrismaClient>);
  login("owner");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("own", () => {
  it("キーが無いか不正な書き込みを実行前に断る", async () => {
    for (const key of [null, "", "a b", "a".repeat(201), "é"]) {
      const response = await POST(
        new Request(url + "notes", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(key === null ? {} : { "Idempotency-Key": key }),
          },
          body: '{"note":"a"}',
        }),
      );
      expect(response.status).toBe(400);
    }
    expect(run).not.toHaveBeenCalled();
    await GET(new Request(url + "notes", { headers: { "Idempotency-Key": "unused" } }));
    expect(run.mock.calls[0]?.[5]).toMatchObject({ key: null });
  });
  it("実行を待つ間に版が変わったら開き直しを知らせる", async () => {
    run.mockRejectedValueOnce(new OwnPaused("release"));
    const response = await post({ note: "a" });
    expect(response.status).toBe(409);
    expect(response.headers.get("X-Own-Release")).toBe("changed");
  });
  it("承認を待つ間は実行しない", async () => {
    vi.mocked(getPrismaClient).mockReturnValue({
      ownRelease: { findFirst: vi.fn().mockResolvedValue({ approvedAt: null }) },
    } as unknown as ReturnType<typeof getPrismaClient>);
    const response = await post({ note: "test" });
    expect(await response.json()).toMatchObject({ detail: "管理者の承認を待っています" });
    expect(run).not.toHaveBeenCalled();
  });
  it("操作名から入出力とキーの要否が決まる", () => {
    const check = (_call: Finance["call"]) => {
      type Read = Parameters<typeof _call<"partners.get">>;
      type Write = Parameters<typeof _call<"partners.create">>;
      expectTypeOf<Read[1]>().toEqualTypeOf<{ id: string }>();
      expectTypeOf<Write[1]["name"]>().toEqualTypeOf<string>();
      expectTypeOf<Write[1]["kind"]>().not.toEqualTypeOf<string>();
      expectTypeOf<Write[2]>().toEqualTypeOf<{ key: string }>();
      expectTypeOf<OperationOutput<"partners.get">["name"]>().toEqualTypeOf<string>();
      expectTypeOf<Read["length"]>().toEqualTypeOf<2 | 3>();
      expectTypeOf<Write["length"]>().toEqualTypeOf<3>();
    };
    expectTypeOf(check).toBeFunction();
  });
  it("ログインが先で、登録のない利用者を断る", async () => {
    vi.mocked(actor).mockRejectedValueOnce(new ActorError());
    expect((await GET(new Request(url + "absent"))).status).toBe(401);
    vi.mocked(resolveUserAccess).mockResolvedValueOnce({ state: "unregistered" });
    expect((await post({})).status).toBe(403);
  });
  it("閲覧、管理者、給与の権限を宣言で判定する", async () => {
    login("viewer");
    const user: CurrentUser = { state: "registered", email, role: "viewer", name: null };
    expect(proxyDecision({ pathname: "/api/own/notes", serverAction: false }, user).kind).toBe(
      "next",
    );
    expect(await (await GET(new Request(url + "notes"))).json()).toEqual({
      id: "user-1",
      role: "viewer",
      name: null,
    });
    expect((await post({})).status).toBe(403);
    login("accountant");
    expect((await GET(new Request(url + "salary"))).status).toBe(403);
    login("accountant", true);
    expect((await GET(new Request(url + "salary"))).status).toBe(200);
  });
  it("未知の道と方法違いを区別する", async () => {
    expect((await GET(new Request(url + "missing"))).status).toBe(404);
    const result = await POST(new Request(url + "salary", { method: "POST" }));
    expect(result.status).toBe(405);
    expect(result.headers.get("allow")).toBe("GET");
    expect(await result.json()).toMatchObject({ status: 405, title: "Method Not Allowed" });
  });
  it("よそのサイトと不正な入力を断り、正しい入力だけを渡す", async () => {
    expect((await post({ note: "a" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post({ note: "a" }, { origin: "https://other.example.test" })).status).toBe(403);
    expect((await post({ note: 1 })).status).toBe(400);
    expect(run).toHaveBeenCalledTimes(1);
    expect((await post({ note: "初回" })).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(2);
  });
  it("ApiError の文は返し、ほかの例外の文は応答とログから除く", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    run.mockRejectedValueOnce(new ApiError("rejected", "訪問日は今日までにしてください"));
    const rejected = await post({ note: "a" });
    expect(rejected.headers.get("content-type")).toContain("application/problem+json");
    expect(await rejected.text()).toContain("訪問日は今日までにしてください");
    expect(log).not.toHaveBeenCalled();
    run.mockRejectedValueOnce(new Error("private"));
    const failed = await post({ note: "a" });
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain("private");

    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  });
});
