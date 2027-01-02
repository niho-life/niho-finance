import { request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { Duplex, PassThrough } from "node:stream";
import { createRequestHandler, type RequestRecord } from "@niho-finance/api";
import { readCalendarFeed, type Db } from "@niho-finance/db";
import { generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readEnv } from "../src/env";
import { createApiServer, forwardedAddress, socketAddress } from "../src/server";

vi.mock("@niho-finance/db", async (original) => ({
  ...(await original<object>()),
  readCalendarFeed: vi.fn(),
}));

/** Nothing here may reach the database. */
const noDatabase = new Proxy({} as Db, {
  get: () => {
    throw new Error("The database must not be used");
  },
});

describe("API のサーバー", () => {
  let server: Server;
  const records: RequestRecord[] = [];

  beforeEach(() => {
    server = createApiServer(
      createRequestHandler({ db: noDatabase, onAnswer: (record) => records.push(record) }),
      socketAddress,
    );
  });
  afterEach(() => server.close());

  // Exercise both HTTP parsers without requiring a listening socket.
  function createConnection() {
    const outgoing = new PassThrough();
    const incoming = new PassThrough();
    const client = Duplex.from({ readable: incoming, writable: outgoing });
    const peer = Duplex.from({ readable: outgoing, writable: incoming });
    client.on("close", () => peer.destroy());
    server.emit("connection", peer);
    return client;
  }

  /** With node:http: `fetch` cleans the URL up and refuses some methods. */
  function send(method: string, path: string, headers: Record<string, string> = {}) {
    return new Promise<{ status: number | undefined; text: string; type: string | undefined }>(
      (resolve, reject) => {
        const req = httpRequest({ createConnection, method, path, headers }, (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (text += chunk));
          res.on("end", () =>
            resolve({ status: res.statusCode, text, type: res.headers["content-type"] }),
          );
        });
        req.on("error", reject);
        req.end();
      },
    );
  }

  it("購読 URL の本文・HEAD・304・制限を HTTP で返す", async () => {
    const key = "A".repeat(43);
    const path = "/calendar/" + key + ".ics";
    const body = "BEGIN:VCALENDAR\\r\\nEND:VCALENDAR\\r\\n";
    vi.mocked(readCalendarFeed).mockResolvedValue({ body, etag: '"example"' });
    expect(await send("GET", path)).toEqual({
      status: 200,
      text: body,
      type: "text/calendar; charset=utf-8",
    });
    expect(await send("HEAD", path)).toMatchObject({ status: 200, text: "" });
    expect(await send("GET", path, { "If-None-Match": '"example"' })).toMatchObject({
      status: 304,
      text: "",
    });
    for (let i = 0; i < 57; i++) expect((await send("HEAD", path)).status).toBe(200);
    expect((await send("GET", path)).status).toBe(429);
    expect(JSON.stringify(records)).not.toContain(key);
  });

  it("未知の鍵と不正な形は同じ 404", async () => {
    vi.mocked(readCalendarFeed).mockResolvedValue(null);
    const key = "B".repeat(43);
    const response = await send("GET", "/calendar/" + key + ".ics");
    expect(response).toEqual({ status: 404, text: "", type: undefined });
    expect(await send("GET", "/calendar/bad.ics")).toEqual(response);
    expect(JSON.stringify(records)).not.toContain(key);
  });

  it("チームだけなら健康確認以外は 404", async () => {
    server.close();
    server = createApiServer(
      createRequestHandler({ db: noDatabase, access: false }),
      socketAddress,
    );
    expect((await send("GET", "/api/health")).status).toBe(200);
    const feed = "/calendar/" + "A".repeat(43) + ".ics";
    for (const path of ["/", "/api/v1/openapi.json", "/api/v1/changes/latest", feed])
      expect((await send("GET", path)).status).toBe(404);
    for (const path of ["/api/v1/changes/latest", "/mcp", "/oauth/token"])
      expect((await send("POST", path)).status).toBe(404);
  });

  it("署名を先に確かめ、キーの誤りと同じ応答を返す", async () => {
    const team = "example-team";
    const audience = "a".repeat(64);
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const access = { team, audience, getKey: () => publicKey };
    server.close();
    server = createApiServer(createRequestHandler({ db: noDatabase, access }), socketAddress);
    const path = "/api/v1/openapi.json";
    const claims = {
      iss: "https://example-team.cloudflareaccess.com",
      type: "app",
      common_name: "test",
      aud: audience,
    };
    const signed = async (changes = {}) => ({
      "Cf-Access-Jwt-Assertion": await new SignJWT({ ...claims, ...changes })
        .setProtectedHeader({ alg: "RS256" })
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey),
    });
    const valid = await signed();
    expect((await send("GET", path, valid)).status).toBe(200);
    const denied = await send("GET", "/api/v1/changes/latest", valid);
    expect(denied.status).toBe(401);
    expect(await send("GET", "/calendar/" + "A".repeat(43) + ".ics")).toEqual(denied);
    expect(await send("POST", "/mcp")).toEqual(denied);
    expect(JSON.parse(denied.text)).toMatchObject({ code: "invalid_key" });
    for (const headers of [
      {},
      await signed({ aud: "b".repeat(64) }),
      await signed({ email: "owner@example.com" }),
    ]) {
      expect(await send("GET", path, headers)).toEqual(denied);
      expect(
        await send("GET", "/api/v1/changes/latest", { ...headers, authorization: "Bearer demo" }),
      ).toEqual(denied);
    }
  });

  it("/api/health は DB を使わずに答える", async () => {
    expect(await send("GET", "/api/health")).toMatchObject({ status: 200, text: '{"ok":true}' });
  });

  it("API の外は、本文の無い 404", async () => {
    for (const path of [
      "/",
      "/settings",
      "/api/jobs/tick",
      "/api/v1",
      "/api/v1/../jobs/tick",
      "/api/v2/partners",
      "//api/v1/partners",
      "http://[",
    ]) {
      expect(await send("GET", path), path).toEqual({ status: 404, text: "", type: undefined });
    }
    expect(await send("POST", "/api/health")).toMatchObject({ status: 404, text: "" });
    expect(await send("TRACE", "/api/v1/partners")).toMatchObject({ status: 404, text: "" });
  });

  it("キーの無い要求は DB を引かずに断り、URL のクエリをログに出さない", async () => {
    records.length = 0;
    const answer = await send("GET", "/api/v1/changes/latest?externalId=SECRET-QUERY");
    expect([answer.status, answer.type]).toEqual([401, "application/problem+json"]);
    expect(records).toEqual([
      {
        operation: "changes.latest",
        status: 401,
        ms: expect.any(Number) as number,
        integrationId: null,
      },
    ]);
  });
});

describe("送信元", () => {
  const from = (header?: string) =>
    ({
      headers: header === undefined ? {} : { "x-forwarded-for": header },
      socket: { remoteAddress: "10.0.0.1" },
    }) as unknown as IncomingMessage;

  it("Cloud Run では、呼び出し元が書いた値でなく最後に足された値を使う", () => {
    expect(forwardedAddress(from("198.51.100.9, 203.0.113.5"))).toBe("203.0.113.5");
    expect(forwardedAddress(from())).toBe("10.0.0.1");
    expect(socketAddress(from("198.51.100.9"))).toBe("10.0.0.1");
  });
});

describe("環境変数", () => {
  const DATABASE_URL = "postgresql://app:example@localhost/niho_finance";

  it("本番だけ外からの接続を受ける", () => {
    expect(
      readEnv({
        DATABASE_URL,
        NODE_ENV: "production",
        K_SERVICE: "api",
        NIHO_FINANCE_DOCUMENTS_BUCKET: "example-documents",
        PORT: "9000",
      }),
    ).toEqual({ databaseUrl: DATABASE_URL, host: "0.0.0.0", port: 9000, onCloudRun: true });
    expect(readEnv({ DATABASE_URL, NODE_ENV: "development" })).toEqual({
      databaseUrl: DATABASE_URL,
      host: "127.0.0.1",
      port: 8080,
      onCloudRun: false,
    });
  });

  it("Access の設定を起動時に検査する", () => {
    const team = "example-team";
    const audience = "a".repeat(64);
    const env = { DATABASE_URL, NIHO_FINANCE_ACCESS_TEAM: team };
    expect(readEnv(env).access).toBe(false);
    expect(readEnv({ ...env, NIHO_FINANCE_ACCESS_API_AUDIENCE: audience }).access).toEqual({
      team,
      audience,
    });
    expect(readEnv({ DATABASE_URL }).access).toBeUndefined();
    expect(() => readEnv({ DATABASE_URL, NIHO_FINANCE_ACCESS_API_AUDIENCE: audience })).toThrow();
    expect(() => readEnv({ ...env, NIHO_FINANCE_ACCESS_TEAM: "-team" })).toThrow();
    expect(() => readEnv({ ...env, NIHO_FINANCE_ACCESS_API_AUDIENCE: "invalid" })).toThrow();
  });

  it("足りない・おかしい値では起動しない", () => {
    expect(() => readEnv({ NODE_ENV: "production" })).toThrow("DATABASE_URL");
    expect(() => readEnv({ NODE_ENV: "production", DATABASE_URL, PORT: "http" })).toThrow("PORT");
    expect(() =>
      readEnv({ NODE_ENV: "production", DATABASE_URL: "postgresql://a:b@localhost/other" }),
    ).toThrow();
  });
});
