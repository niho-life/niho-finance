// Requires features: ai books customers expenses invoicing hours library attendance workflow
import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  aiCaller,
  aiEnabled,
  aiTools,
  appendAuditLog,
  reserveAiRead,
  enabledFeatures,
  featureColumns,
  AI_AREAS,
  type AiCaller,
  type Db,
} from "@niho-finance/db";
import { z } from "zod";
import { createRequestHandler, type RequestRecord } from "../src";

vi.mock("@niho-finance/db", async (original) => {
  const real = await original<{ aiTools: typeof aiTools }>();
  return {
    ...real,
    aiEnabled: vi.fn(),
    aiCaller: vi.fn(),
    aiTools: vi.fn(real.aiTools),
    appendAuditLog: vi.fn(),
    reserveAiRead: vi.fn(),
  };
});
const apiOrigin = "https://api.example.invalid",
  appUrl = "https://app.example.invalid";
const token = "T".repeat(43);
const records: RequestRecord[] = [];
type Reply = {
  result: {
    protocolVersion: string;
    tools: { inputSchema: object; annotations: object }[];
    structuredContent: unknown;
    content: { text: string }[];
  };
  error: { code: number };
};
const read = async (response: Response) => (await response.json()) as Reply;
const db = { customer: { findFirst: () => null } } as unknown as Db;
const handler = () =>
  createRequestHandler({ db, apiOrigin, appUrl, onAnswer: (r) => records.push(r) });
const version = "2026-07-28";
const meta = { "io.modelcontextprotocol/protocolVersion": version };
const modernHeaders = (method: string, name?: string) => ({
  "MCP-Protocol-Version": version,
  "Mcp-Method": method,
  ...(name && { "Mcp-Name": name }),
});
const rpc = (method: string, params: object = {}) => ({ jsonrpc: "2.0", id: 1, method, params });
const send = (body: unknown, headers: Record<string, string> = {}) =>
  handler()(
    new Request(apiOrigin + "/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    "source",
  );
const post = (body: string) =>
  handler()(
    new Request(apiOrigin + "/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    }),
    "source",
  );
beforeEach(() => {
  vi.resetAllMocks();
  records.length = 0;
  vi.mocked(aiEnabled).mockResolvedValue(true);
  vi.mocked(reserveAiRead).mockResolvedValue(true);
  vi.mocked(aiCaller).mockResolvedValue({
    connection: { id: "one", client: "Claude" },
    user: { id: "one", email: "test@example.invalid", role: "owner" },
    enabled: enabledFeatures(featureColumns),
    areas: [...AI_AREAS],
  } as AiCaller);
});
describe("AI の入口", () => {
  it("公開 URL と完全一致の道を使う", async () => {
    const handle = handler();
    for (const path of [
      "/mcp/",
      "//mcp",
      "/%2fmcp",
      "/oauth/token/",
      "/oauth//token",
      "/.well-known/oauth-protected-resource/mcp/",
      "/.well-known/oauth-authorization-server/",
    ])
      expect((await handle(new Request(apiOrigin + path), "source")).status).toBe(404);
    for (const method of ["GET", "DELETE"])
      expect((await handle(new Request(apiOrigin + "/mcp", { method }), "source")).status).toBe(
        405,
      );
    const metadata = await handle(
      new Request("https://other.example.invalid/.well-known/oauth-authorization-server"),
      "source",
    );
    expect(await metadata.json()).toMatchObject({
      issuer: apiOrigin,
      authorization_endpoint: appUrl + "/connect/ai",
      token_endpoint: apiOrigin + "/oauth/token",
    });
    vi.mocked(aiEnabled).mockResolvedValue(false);
    expect((await send(rpc("ping"))).status).toBe(404);
  });
  it("Origin と Bearer を確かめる", async () => {
    expect((await send(rpc("ping"), { origin: "https://claude.ai.example.invalid" })).status).toBe(
      403,
    );
    expect((await send(rpc("ping"), { origin: "https://chatgpt.com" })).status).toBe(200);
    vi.mocked(aiCaller).mockResolvedValue(null);
    const response = await send(rpc("ping"));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="' +
        apiOrigin +
        '/.well-known/oauth-protected-resource/mcp", scope="read"',
    );
    expect(JSON.stringify(records)).not.toContain(token);
  });
  it("誤った番号とトークンを送信元ごとに数える", async () => {
    const handle = handler();
    const bad = () =>
      handle(
        new Request(apiOrigin + "/oauth/token", { method: "POST", body: "code=" + token }),
        "one",
      );
    for (let i = 0; i < 20; i++) expect((await bad()).status).toBe(400);
    expect((await handle(new Request(apiOrigin + "/mcp", { method: "POST" }), "one")).status).toBe(
      429,
    );
    expect((await handle(new Request(apiOrigin + "/mcp", { method: "POST" }), "two")).status).toBe(
      401,
    );
  });
  it("道具の入力と読み取りの上限を検査する", async () => {
    const call = (args: object) =>
      send(
        rpc("tools/call", { name: "search_customers", arguments: args, _meta: meta }),
        modernHeaders("tools/call", "search_customers"),
      );
    expect((await read(await call({ q: token, other: token }))).result).toMatchObject({
      isError: true,
      resultType: "complete",
    });
    vi.mocked(reserveAiRead).mockResolvedValue(false);
    const result = await read(await call({ q: token }));
    expect(result.result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(appendAuditLog).not.toHaveBeenCalled();
    expect((await read(await send({ ...rpc("ping"), params: [] }))).error.code).toBe(-32602);
  });
  it("配列、重複、上限を超えた本文を拒む", async () => {
    expect((await send([rpc("ping")])).status).toBe(400);
    expect((await send("a".repeat(1024 * 1024))).status).toBe(413);
    for (const body of ["code=" + token + "&code=x", "x=" + token.repeat(400)]) {
      const response = await post(body);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ error: "invalid_request" });
    }
  });
  it("旧版の初期化と通知", async () => {
    for (const protocolVersion of ["2025-06-18", "2025-11-25", "unknown"]) {
      const response = await send(
        rpc("initialize", {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: "example", version: "1" },
        }),
      );
      expect((await read(response)).result.protocolVersion).toBe(
        protocolVersion === "unknown" ? "2025-11-25" : protocolVersion,
      );
      expect(response.headers.has("mcp-session-id")).toBe(false);
    }
    const notice = await send({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notice.status).toBe(202);
    expect(await notice.text()).toBe("");
  });
  it("新版の版照合、発見、一覧と JSON Schema", async () => {
    const modern = (method: string, header = version) =>
      send(rpc(method, { _meta: meta }), {
        ...modernHeaders(method),
        "MCP-Protocol-Version": header,
      });
    expect((await read(await modern("tools/list", "2025-11-25"))).error.code).toBe(-32020);
    expect(
      (await read(await send(rpc("ping"), { "MCP-Protocol-Version": "unknown" }))).error,
    ).toMatchObject({
      code: -32022,
      data: { supported: [version, "2025-11-25", "2025-06-18"], requested: "unknown" },
    });
    expect((await modern("other")).status).toBe(404);
    expect((await read(await modern("server/discover"))).result).toMatchObject({
      resultType: "complete",
      supportedVersions: [version, "2025-11-25", "2025-06-18"],
      capabilities: { tools: {} },
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "NIHO Office" } },
      ttlMs: 300000,
      cacheScope: "private",
    });
    const { result } = await read(await modern("tools/list"));
    expect(result).toMatchObject({ ttlMs: 300000, cacheScope: "private" });
    expect(result.tools).toHaveLength(10);
    for (const tool of result.tools) {
      expect(tool.inputSchema).toMatchObject({
        type: "object",
        additionalProperties: false,
      });
      expect(tool.inputSchema).toHaveProperty("properties");
      expect(tool.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      });
    }
  });
  it("新版は、見出しの操作と道具の名前が本文と合うことを求める", async () => {
    const call = rpc("tools/call", { name: "search_customers", arguments: {}, _meta: meta });
    const code = async (headers: Record<string, string>) =>
      (await read(await send(call, headers))).error?.code;
    const { "Mcp-Method": _, ...noMethod } = modernHeaders("tools/call", "search_customers");
    for (const headers of [
      {},
      noMethod,
      modernHeaders("tools/list", "search_customers"),
      modernHeaders("tools/call"),
      modernHeaders("tools/call", "list_deals"),
    ])
      expect(await code(headers)).toBe(-32020);
    const encoded = "=?base64?" + Buffer.from("search_customers").toString("base64") + "?=";
    for (const name of ["search_customers", encoded])
      expect(await code(modernHeaders("tools/call", name))).toBeUndefined();
  });
  it("1 件を読んだら、付いている記録が 0 件でも、どれを読んだかを監査に残す", async () => {
    vi.mocked(aiTools).mockReturnValueOnce([
      {
        name: "get_customer",
        title: "顧客",
        description: "",
        area: "customers",
        allowed: () => true,
        input: z.object({}),
        run: () => Promise.resolve({ item: { id: "customer-1" }, count: 0, more: false }),
      },
    ]);
    await send(rpc("tools/call", { name: "get_customer" }));
    expect(appendAuditLog).toHaveBeenCalledExactlyOnceWith(
      db,
      expect.objectContaining({
        action: "ai.read",
        entity: "ai_connection",
        after: expect.objectContaining({ id: "customer-1", count: 0 }) as object,
      }),
    );
  });
  it("監査が失敗したら結果も入力も出さない", async () => {
    const call = rpc("tools/call", { name: "search_customers", arguments: { q: "架空の質問" } });
    const client = await aiCaller(db, token, new Date());
    const mock = {
      ...db,
      $queryRaw: () => [],
      customer: { findMany: () => [] },
    } as unknown as Db;
    const handle = createRequestHandler({
      db: mock,
      apiOrigin,
      appUrl,
      onAnswer: (r) => records.push(r),
    });
    const request = () =>
      new Request(apiOrigin + "/mcp", {
        method: "POST",
        headers: { authorization: "Bearer " + token },
        body: JSON.stringify(call),
      });
    expect(client).toBeTruthy();
    const result = (await read(await handle(request(), "one"))).result;
    expect(result.structuredContent).toMatchObject({ count: 0, items: [] });
    expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent);
    vi.mocked(appendAuditLog).mockRejectedValue(new Error(token));
    const failure = await read(await handle(request(), "one"));
    expect(failure.result).toEqual({
      isError: true,
      content: [{ type: "text", text: "読み取れませんでした" }],
    });
    expect(JSON.stringify(records)).not.toContain(token);
    expect(JSON.stringify(vi.mocked(appendAuditLog).mock.calls)).not.toContain("架空の質問");
  });
});
