// Requires features: invoicing
import { describe, it, expect, vi, beforeEach, afterEach, expectTypeOf } from "vitest";
import { GET, POST } from "../app/api/own/[...path]/route";
import { ApiError, type Finance, type OperationOutput } from "#finance/server";
import { checkContract } from "../lib/own/contract";
import { type CurrentUser, proxyDecision } from "../lib/authz";
import { getPrismaClient, resolveUserAccess } from "@niho-finance/db";
import type * as Actor from "../lib/actor";
import type * as Db from "@niho-finance/db";
import { actor, ActorError } from "../lib/actor";

const run = vi.hoisted(() =>
  vi.fn((_finance: Finance, input: { note: string }) => Promise.resolve({ note: input.note })),
);
vi.mock("../.own/server", async () => {
  const { defineOwnApi } = await import("#finance/server");
  const { z } = await import("zod");
  return {
    default: {
      api: [
        defineOwnApi({
          method: "POST",
          path: "/notes",
          input: z.strictObject({ note: z.string() }),
          run,
        }),
        defineOwnApi({
          method: "GET",
          path: "/notes",
          access: "viewer",
          input: z.strictObject({}),
          run: ({ user }) => Promise.resolve(user),
        }),
        defineOwnApi({
          method: "GET",
          path: "/salary",
          access: "payroll",
          input: z.strictObject({}),
          run: () => Promise.resolve({}),
        }),
      ],
    },
  };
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
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(actor).mockResolvedValue(email);
  vi.mocked(getPrismaClient).mockReturnValue({} as ReturnType<typeof getPrismaClient>);
  login("owner");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("own", () => {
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
  it("番号の不一致だけを知らせる", () => {
    expect(() => checkContract({ contract: 1 })).not.toThrow();
    expect(() => checkContract({ contract: 2, version: "private" })).toThrow(
      /^own contract 2 .*1。.*そろえてください$/,
    );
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
    expect(run).not.toHaveBeenCalled();
    expect((await post({ note: "初回" })).status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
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
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  });
  it("15 秒で打ち切る", async () => {
    vi.useFakeTimers();
    run.mockImplementationOnce(() => new Promise(() => {}));
    const result = post({ note: "a" });
    await vi.advanceTimersByTimeAsync(15000);
    expect((await result).status).toBe(500);
  });
});
