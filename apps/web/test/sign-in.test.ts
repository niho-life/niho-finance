// Requires features: books invoicing expenses attendance payroll
import type * as Db from "@niho-finance/db";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SignJWT, UnsecuredJWT, exportJWK, generateKeyPair } from "jose";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signInMethods } from "../lib/sign-in/config";
import { safeNext } from "../lib/sign-in/next";
import { verifyTicket } from "../lib/sign-in/handoff";
import { proxyDecision, toCurrentUser } from "../lib/authz";
import { ActorError, actorFromHeaders } from "../lib/actor";
import { proxy } from "../proxy";
import { GET, POST } from "../app/sign-in/handoff/route";
import { POST as signOut } from "../app/sign-out/route";

const db = vi.hoisted(() => ({
  getPrismaClient: vi.fn(),
  lockSettings: vi.fn(),
  runInTransaction: (client: unknown, work: (tx: unknown) => unknown) => work(client),
  createSignInSession: vi.fn(),
  endSignInSession: vi.fn(),
  signInEmail: vi.fn(),
  resolveUserAccess: vi.fn(),
}));
vi.mock("@niho-finance/db", async (load) => ({
  ...(await load<typeof Db>()),
  ...db,
}));

const origin = "https://example.co.jp";
const secret = "a".repeat(32);
const email = "owner@example.com";
const systemOrigin = "https://system.example.co.jp";
const handoff = {
  NIHO_FINANCE_APP_URL: origin,
  NIHO_FINANCE_HANDOFF_SECRET: secret,
  NIHO_FINANCE_HANDOFF_SYSTEM_URL: systemOrigin + "/start",
};
const oidc = {
  NIHO_FINANCE_APP_URL: origin,
  NIHO_FINANCE_OIDC_ISSUER: "https://example.co.jp/identity",
  NIHO_FINANCE_OIDC_CLIENT_ID: "client",
  NIHO_FINANCE_OIDC_CLIENT_SECRET: "secret",
};
const iap = { NIHO_FINANCE_IAP_AUDIENCE: "audience" };

function configure() {
  for (const [name, value] of Object.entries(handoff)) vi.stubEnv(name, value);
  vi.stubEnv("NIHO_FINANCE_IAP_AUDIENCE", "");
  vi.stubEnv("NIHO_FINANCE_FIRST_OWNER", "");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Cloudflare Access", () => {
  const config = {
    NIHO_FINANCE_ACCESS_TEAM: "example-team",
    NIHO_FINANCE_ACCESS_AUDIENCE: "a".repeat(64),
    NIHO_FINANCE_APP_URL: "https://example.com",
    NIHO_FINANCE_FIRST_OWNER: "Owner@Example.com",
  };
  const configureAccess = () => {
    for (const [key, value] of Object.entries(config)) vi.stubEnv(key, value);
  };

  it("設定の不足・混在・不正な URL を断る", () => {
    expect(signInMethods(config)).toEqual({
      kind: "access",
      team: "example-team",
      audience: "a".repeat(64),
      secure: true,
      firstOwner: email,
      origin: "https://example.com",
    });
    for (const change of [
      ...Object.keys(config).map((key) => ({ [key]: undefined })),
      iap,
      oidc,
      handoff,
      { NIHO_FINANCE_OIDC_NAME: "test" },
      { NIHO_FINANCE_EMBED_ORIGINS: "https://portal.example.com" },
      { NIHO_FINANCE_ACCESS_TEAM: "Example" },
      { NIHO_FINANCE_ACCESS_AUDIENCE: "wrong" },
      ...[
        "http://localhost",
        "https://example.com/path",
        "https://example.com/?",
        "https://example.com/#",
      ].map((url) => ({ NIHO_FINANCE_APP_URL: url })),
    ])
      expect(() => signInMethods({ ...config, ...change })).toThrow(
        "ログインの設定を確認してください",
      );
  });

  it("最初の管理者を登録メールに限る", () => {
    configureAccess();
    const first = { state: "first_owner" } as const;
    expect(toCurrentUser(email, first).state).toBe("first_owner");
    expect(toCurrentUser("other@example.com", first).state).toBe("unregistered");
  });

  it("登録の取引でも設定と違うメールを断る", async () => {
    const { registerFirstOwner, SettingsError } =
      await vi.importActual<typeof Db>("@niho-finance/db");
    const tx = {
      $queryRaw: vi.fn(),
      user: { count: vi.fn().mockResolvedValue(0), create: vi.fn() },
    };
    for (const firstOwner of ["", "other@example.com"]) {
      await expect(
        registerFirstOwner(tx as unknown as Db.Db, email, { actor: email, firstOwner }),
      ).rejects.toBeInstanceOf(SettingsError);
    }
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.user.count).toHaveBeenCalledTimes(2);
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it("開発環境でも未確認の要求を 401 にし、確認後の転送には公開 URL を使う", async () => {
    configureAccess();
    vi.stubEnv("NIHO_FINANCE_ENV", "local");
    vi.stubEnv("NIHO_FINANCE_ACTOR", email);
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const keys = { keys: [{ ...(await exportJWK(publicKey)), kid: "test" }] };
    const fetchKeys = vi.fn().mockResolvedValue(Response.json(keys));
    vi.stubGlobal("fetch", fetchKeys);
    const request = (headers: Record<string, string>, path = "/") =>
      new NextRequest("http://proxy:80" + path, { headers });
    for (const headers of [
      {},
      { "Cf-Access-Authenticated-User-Email": email },
      { cookie: "CF_Authorization=test" },
      { "Cf-Access-Jwt-Assertion": "invalid" },
    ] as Record<string, string>[]) {
      await expect(actorFromHeaders(new Headers(headers))).rejects.toBeInstanceOf(ActorError);
      const response = await proxy(request(headers));
      expect(response.status).toBe(401);
      expect(response.headers.get("content-security-policy")).toContain("script-src");
      expect(response.headers.get("location")).toBeNull();
    }
    expect((await proxy(request({}, "/sign-in"))).status).toBe(401);
    expect(db.resolveUserAccess).not.toHaveBeenCalled();
    const token = await new SignJWT({ email, type: "app" })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer("https://example-team.cloudflareaccess.com")
      .setAudience(config.NIHO_FINANCE_ACCESS_AUDIENCE)
      .setIssuedAt()
      .setNotBefore("0s")
      .setExpirationTime("5m")
      .setSubject("test")
      .sign(privateKey);
    const headers = { "Cf-Access-Jwt-Assertion": token };
    expect(await actorFromHeaders(new Headers(headers))).toBe(email);
    db.resolveUserAccess.mockResolvedValueOnce({ state: "unregistered" });
    expect((await proxy(request(headers))).headers.get("location")).toBe(
      "https://example.com/forbidden?reason=unregistered",
    );
    expect(fetchKeys).toHaveBeenCalledTimes(1);
    expect(fetchKeys).toHaveBeenCalledWith(
      "https://example-team.cloudflareaccess.com/cdn-cgi/access/certs",
      expect.anything(),
    );
    db.resolveUserAccess.mockResolvedValueOnce({
      state: "registered",
      user: { role: "owner", acceptedAt: new Date() },
    });
    expect((await proxy(request(headers))).headers.get("x-middleware-next")).toBe("1");
    // The refusal is drawn by the same server, not fetched through the entrance again.
    db.resolveUserAccess.mockResolvedValueOnce({
      state: "registered",
      user: { role: "employee", acceptedAt: new Date() },
    });
    const refused = await proxy(request(headers, "/settings"));
    expect(refused.status).toBe(403);
    expect(refused.headers.get("x-middleware-request-content-security-policy")).toBe(
      refused.headers.get("content-security-policy"),
    );
    expect(refused.headers.get("x-middleware-rewrite")).toBe(
      "http://proxy/forbidden?reason=employee",
    );
    expect(
      (
        await signOut(
          new NextRequest("http://proxy/sign-out", {
            method: "POST",
            headers: { ...headers, origin: "https://example.com" },
          }),
        )
      ).status,
    ).toBe(303);
  });

  it("登録の有無や期限にかかわらず、同じ送信元の POST でログアウトする", async () => {
    configureAccess();
    const { privateKey } = await generateKeyPair("RS256");
    const expired = await new SignJWT({ type: "app", email })
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setAudience(config.NIHO_FINANCE_ACCESS_AUDIENCE)
      .setIssuer("https://example-team.cloudflareaccess.com")
      .setSubject("test")
      .setIssuedAt(1)
      .setNotBefore(1)
      .setExpirationTime(2)
      .sign(privateKey);
    for (const token of ["", expired]) {
      const request = new NextRequest("http://proxy/sign-out", {
        method: "POST",
        headers: {
          origin: "https://example.com",
          "Cf-Access-Jwt-Assertion": token,
        },
      });
      expect((await proxy(request)).headers.get("x-middleware-next")).toBe("1");
      const response = await signOut(request);
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("https://example.com/cdn-cgi/access/logout");
    }
    for (const origin of ["https://other.example.com", "null", ""]) {
      expect(
        (
          await signOut(
            new NextRequest("http://proxy/sign-out", { method: "POST", headers: { origin } }),
          )
        ).status,
      ).toBe(403);
    }
    expect(db.endSignInSession).not.toHaveBeenCalled();
    expect(db.resolveUserAccess).not.toHaveBeenCalled();
  });
});

describe("sign-in settings", () => {
  it("selects the configured methods only", () => {
    expect(signInMethods({}).kind).toBe("local");
    expect(signInMethods({ NIHO_FINANCE_ENV: "prod" }).kind).toBe("disabled");
    expect(signInMethods({ ...iap, NIHO_FINANCE_APP_URL: origin }).kind).toBe("iap");
    expect(signInMethods({ NIHO_FINANCE_APP_URL: "http://localhost:3000" }).kind).toBe("local");
    const tenant = "12345678-1234-1234-1234-123456789abc";
    expect(
      signInMethods({
        ...oidc,
        NIHO_FINANCE_OIDC_ISSUER: "https://login.microsoftonline.com/" + tenant + "/v2.0",
        NIHO_FINANCE_OIDC_EMAIL_CLAIM: "preferred_username",
      }),
    ).toMatchObject({ oidc: { tenant, preferredUsername: true } });
    expect(signInMethods(oidc)).toMatchObject({
      kind: "session",
      oidc: { name: "Google" },
      handoff: undefined,
    });
    expect(signInMethods(handoff)).toMatchObject({
      kind: "session",
      oidc: undefined,
      handoff: { secret },
    });
    expect(
      signInMethods({ ...oidc, ...handoff, NIHO_FINANCE_APP_URL: "http://localhost:3000" }),
    ).toMatchObject({
      kind: "session",
      secure: false,
      oidc: { name: "Google" },
      handoff: { secret },
    });
  });

  it("rejects conflicting, incomplete and unsafe settings", () => {
    for (const invalid of [
      { ...iap, ...handoff },
      { NIHO_FINANCE_APP_URL: origin },
      { NIHO_FINANCE_ENV: "prod" as const, NIHO_FINANCE_APP_URL: "http://localhost:3000" },
      { NIHO_FINANCE_FIRST_OWNER: email, NIHO_FINANCE_APP_URL: origin },
      { ...handoff, NIHO_FINANCE_HANDOFF_SYSTEM_URL: undefined },
      { ...handoff, NIHO_FINANCE_HANDOFF_SECRET: undefined },
      { ...oidc, NIHO_FINANCE_OIDC_EMAIL_CLAIM: "email" },
      { ...oidc, NIHO_FINANCE_OIDC_EMAIL_CLAIM: "preferred_username" },
      { ...iap, ...oidc },
      { ...oidc, NIHO_FINANCE_OIDC_CLIENT_ID: undefined },
      { ...handoff, NIHO_FINANCE_HANDOFF_SECRET: "x".repeat(31) },
      { ...oidc, NIHO_FINANCE_APP_URL: undefined },
      { ...handoff, NIHO_FINANCE_APP_URL: "http://example.co.jp" },
      { ...oidc, NIHO_FINANCE_OIDC_EMAIL_CLAIM: "other" },
      ...["common", "organizations", "consumers", "{tenantid}", "not-a-guid"].map((tenant) => ({
        ...oidc,
        NIHO_FINANCE_OIDC_EMAIL_CLAIM: "preferred_username",
        NIHO_FINANCE_OIDC_ISSUER: "https://login.microsoftonline.com/" + tenant + "/v2.0",
      })),
    ])
      expect(() => signInMethods(invalid)).toThrow("ログインの設定を確認してください");
  });

  it("allows only application paths", () => {
    for (const value of [
      null,
      "https://example.co.jp",
      "//example.co.jp",
      "/a//b",
      "/\\a",
      "/a\nb",
      "/a\u007f",
      "/sign-in/oidc",
      "/api/health",
      "/api",
      "/_next",
      "/_next/static",
      "/a/../sign-out",
      "/a/%2e%2e/api?x=1",
      "/a/%252e%252e/%255fnext",
      "/a/../sign-in#start",
      "/" + "あ".repeat(342),
      "/%2fexample.co.jp",
      "/%255c",
      "/%61pi/jobs",
    ]) {
      expect(safeNext(value)).toBe("/");
    }
    expect(safeNext("/books?tab=reports")).toBe("/books?tab=reports");
    expect(safeNext("/books?_rsc=1&tab=reports&%5Frsc=2&__nextLocale=ja")).toBe(
      "/books?tab=reports",
    );
    expect(safeNext("/me?_rsc=1")).toBe("/me");
    expect(safeNext("/books?nxtPtab=1&tab=reports&nxtIid=2#top")).toBe("/books?tab=reports#top");
    const limit = "/" + "あ".repeat(341);
    expect(safeNext(limit + "?_rsc=1")).toBe(limit);
  });

  it("restricts only the first owner of a self-hosted book", () => {
    configure();
    const access = { state: "first_owner" } as const;
    expect(toCurrentUser(email, access).state).toBe("unregistered");
    vi.stubEnv("NIHO_FINANCE_FIRST_OWNER", "Owner@Example.com");
    expect(toCurrentUser(email, access).state).toBe("first_owner");
    expect(toCurrentUser("other@example.com", access).state).toBe("unregistered");
    vi.stubEnv("NIHO_FINANCE_HANDOFF_SECRET", "");
    vi.stubEnv("NIHO_FINANCE_HANDOFF_SYSTEM_URL", "");
    vi.stubEnv("NIHO_FINANCE_APP_URL", "http://localhost:3000");
    vi.stubEnv("NIHO_FINANCE_FIRST_OWNER", "");
    expect(toCurrentUser(email, access).state).toBe("first_owner");
    vi.stubEnv("NIHO_FINANCE_IAP_AUDIENCE", "audience");
    expect(toCurrentUser(email, access).state).toBe("first_owner");
  });
});

const iat = Math.floor(Date.now() / 1000);
const claims = { aud: origin, email, iat, exp: iat + 60, jti: "1".repeat(16) };

function ticket(overrides = {}, key = secret) {
  return new SignJWT({ ...claims, ...overrides })
    .setProtectedHeader({ alg: "HS256" })
    .sign(Buffer.from(key));
}

describe("handoff", () => {
  it("checks the signature, claims, lifetime and clock", async () => {
    const verify = (value: string) => verifyTicket(value, secret, origin, new Date(iat * 1000));
    const valid = await ticket();
    expect(await verify(valid)).toEqual({ method: "handoff", email, jti: claims.jti });
    expect(await verify(await ticket({ iat: iat - 60, exp: iat - 6 }))).toBe("expired");
    expect(await verify(await ticket({ iat: iat - 60, exp: iat - 4 }))).toMatchObject({ email });
    for (const invalid of [
      await ticket({ exp: iat + 61 }),
      await ticket({ exp: undefined }),
      await ticket({ iat: undefined }),
      await ticket({ iat: iat + 6 }),
      await ticket({ aud: "https://example.com" }),
      await ticket({ aud: [origin] }),
      await ticket({}, "b".repeat(32)),
      new UnsecuredJWT(claims).encode(),
      valid.split(".").slice(0, 2).join(".") + ".",
      await ticket({ jti: undefined }),
      await ticket({ jti: "short" }),
      await ticket({ email: undefined }),
    ])
      expect(await verify(invalid)).toBe("invalid");
  });

  it("checks the system origin and access before issuing a session", async () => {
    configure();
    const valid = await ticket();
    const post = (headers: HeadersInit) =>
      POST(
        new Request(origin + "/sign-in/handoff", {
          method: "POST",
          headers,
          body: new URLSearchParams({ ticket: valid }),
        }),
      );
    for (const headers of [
      new Headers(),
      { origin: "null" },
      { origin },
      { origin: systemOrigin + "/start" },
      { origin: systemOrigin + ".invalid" },
    ]) {
      expect((await post(headers)).headers.get("location")).toBe(
        origin + "/sign-in?reason=invalid",
      );
    }
    expect(db.resolveUserAccess).not.toHaveBeenCalled();
    db.resolveUserAccess.mockResolvedValueOnce({ state: "first_owner" });
    const denied = await post({ origin: systemOrigin });
    expect(denied.headers.get("location")).toBe(origin + "/forbidden?reason=unregistered");
    // よそのサイトからの POST では以前のクッキーが届かないので、届かなくても消す。
    expect(denied.headers.get("set-cookie")).toContain("__Host-niho_session=; Path=/; Max-Age=0");
    const previous = "x".repeat(43);
    db.resolveUserAccess.mockResolvedValueOnce({ state: "unregistered" });
    const switched = await post({
      origin: systemOrigin,
      cookie: "__Host-niho_session=" + previous,
    });
    expect(switched.headers.get("location")).toBe(origin + "/forbidden?reason=unregistered");
    expect(switched.headers.get("set-cookie")).toContain("__Host-niho_session=; Path=/; Max-Age=0");
    expect(db.endSignInSession).toHaveBeenCalledWith(undefined, previous);
    expect(db.createSignInSession).not.toHaveBeenCalled();
  });

  it("accepts only a bounded POST and reports reuse without a credential", async () => {
    configure();
    expect(GET().status).toBe(405);
    db.resolveUserAccess
      .mockResolvedValueOnce({ state: "registered", user: { role: "viewer" } })
      .mockResolvedValueOnce({ state: "registered", user: { role: "viewer" } });
    const post = (value: string) =>
      POST(
        new Request(origin + "/sign-in/handoff", {
          method: "POST",
          headers: { origin: systemOrigin },
          body: new URLSearchParams({ ticket: value, next: "/me" }),
        }),
      );
    const valid = await ticket();
    expect((await post(valid + "x".repeat(8192))).headers.get("location")).toBe(
      origin + "/sign-in?reason=invalid",
    );
    expect(db.createSignInSession).not.toHaveBeenCalled();
    db.createSignInSession
      .mockResolvedValueOnce({ token: "session", expiresAt: new Date() })
      .mockResolvedValueOnce(null);
    const response = await post(valid);
    expect(response.headers.get("location")).toBe(origin + "/me");
    expect(response.headers.get("set-cookie")).toMatch(
      /__Host-niho_session=session; Path=\/;.*Secure; HttpOnly; SameSite=lax/iu,
    );
    expect((await post(valid)).headers.get("location")).toBe(origin + "/sign-in?reason=reused");
  });

  for (const [command, ext] of [
    ["php", "php"],
    ["node", "mjs"],
    ["python3", "py"],
  ]) {
    it("verifies the " + ext + " sample", async (context) => {
      const path = fileURLToPath(
        new URL("../../../docs/integration/samples/handoff." + ext, import.meta.url),
      );
      const result = spawnSync(command!, [path], {
        encoding: "utf8",
        env: { NODE_ENV: "test", PATH: process.env.PATH, ...handoff, SIGNED_IN_EMAIL: email },
      });
      if ((result.error as NodeJS.ErrnoException)?.code === "ENOENT") context.skip();
      expect(result.status).toBe(0);
      expect(
        result.stdout.includes(
          'method="post" target="finance" action="' + origin + '/sign-in/handoff"',
        ),
      ).toBe(true);
      const value = result.stdout.match(/name="ticket" value="([^"]+)"/u)?.[1];
      expect(await verifyTicket(value!, secret, origin)).toMatchObject({
        method: "handoff",
        email,
      });
    });
  }
});

describe("requests", () => {
  it("要求ごとに nonce を作り、みせかけの見出しを捨てる", async () => {
    configure();
    const headers = {
      "content-security-policy": "script-src 'nonce-forged'",
      "content-security-policy-report-only": "script-src 'nonce-forged'",
      "x-nonce": "forged",
    };
    const nonces = new Set<string>();
    for (const path of ["/sign-in", "/sign-in", "/forbidden"]) {
      const response = await proxy(new NextRequest(origin + path, { headers }));
      const policy = response.headers.get("content-security-policy");
      const nonce = policy?.match(/'nonce-([^']+)'/u)?.[1];
      expect(Buffer.from(nonce!, "base64").length).toBeGreaterThanOrEqual(16);
      expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
      expect(response.headers.has("x-middleware-request-x-nonce")).toBe(false);
      expect(response.headers.has("x-middleware-request-content-security-policy-report-only")).toBe(
        false,
      );
      nonces.add(nonce!);
    }
    expect(nonces.size).toBe(3);
  });
  it("書き換え先の画面に nonce を渡し、証憑ではプログラムを動かさない", async () => {
    configure();
    const headers = { cookie: "__Host-niho_session=" + "x".repeat(43) };
    db.signInEmail.mockResolvedValue(email);
    db.resolveUserAccess.mockResolvedValue({
      state: "registered",
      user: { role: "owner", acceptedAt: new Date() },
    });
    const page = await proxy(new NextRequest(origin + "/books/evidence/id", { headers }));
    expect(page.headers.get("x-middleware-rewrite")).toBe(origin + "/documents/id");
    expect(page.headers.get("x-middleware-request-content-security-policy")).toBe(
      page.headers.get("content-security-policy"),
    );
    expect(page.headers.get("content-security-policy")).toContain("'nonce-");
    const file = await proxy(new NextRequest(origin + "/api/documents/id/file", { headers }));
    expect(file.headers.get("x-middleware-next")).toBe("1");
    expect(file.headers.get("content-security-policy")).toContain("script-src 'none'");
    db.resolveUserAccess.mockRejectedValueOnce(new Error("lookup failed"));
    const failure = await proxy(new NextRequest(origin + "/api/documents/id/file", { headers }));
    expect(failure.status).toBe(500);
    expect(failure.headers.get("content-security-policy")).toContain("script-src 'none'");
  });
  it("redirects pages only and checks the registered user on every request", async () => {
    configure();
    const page = new NextRequest(origin + "/books?tab=reports&_rsc=abc");
    const redirect = await proxy(page);
    expect(redirect.headers.get("content-security-policy")).toContain("'nonce-");
    expect(redirect.headers.get("location")).toBe(
      origin + "/sign-in?next=%2Fbooks%3Ftab%3Dreports",
    );
    const entry = await proxy(new NextRequest(origin + "/sign-in"));
    expect(entry.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    vi.stubEnv("NIHO_FINANCE_EMBED_ORIGINS", "https://portal.example.co.jp");
    for (const path of ["/sign-in", "/sign-in/handoff", "/books"]) {
      const embedded = await proxy(new NextRequest(origin + path));
      expect(embedded.headers.get("content-security-policy")).toContain(
        "base-uri 'self'; frame-ancestors 'self' https://portal.example.co.jp",
      );
      expect(embedded.headers.get("x-frame-options")).toBeNull();
    }
    const api = await proxy(new NextRequest(origin + "/api/comments"));
    expect(api.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    vi.stubEnv("NIHO_FINANCE_EMBED_ORIGINS", "");
    expect(entry.headers.get("x-middleware-next")).toBe("1");
    expect(entry.headers.get("cache-control")).toBe("no-store");
    const denied = await proxy(new NextRequest(origin + "/api/comments"));
    expect(denied.status).toBe(401);
    expect(denied.headers.get("content-security-policy")).toContain("script-src 'none'");
    expect(
      (
        await proxy(
          new NextRequest(origin + "/books", {
            method: "POST",
            headers: { "next-action": "test" },
          }),
        )
      ).status,
    ).toBe(401);
    const headers = { cookie: "__Host-niho_session=" + "x".repeat(43) };
    db.signInEmail.mockResolvedValue(email);
    expect(await actorFromHeaders(new Headers(headers))).toBe(email);
    db.resolveUserAccess.mockResolvedValue({ state: "unregistered" });
    expect(
      (await proxy(new NextRequest(origin + "/books", { headers }))).headers.get("location"),
    ).toBe(origin + "/forbidden?reason=unregistered");
    expect(proxyDecision({ pathname: "/", serverAction: false }, null)).toMatchObject({
      kind: "forbidden_page",
      status: 401,
    });
  });

  it("fails closed on conflicting settings", async () => {
    configure();
    vi.stubEnv("NIHO_FINANCE_IAP_AUDIENCE", "audience");
    const error = await proxy(new NextRequest(origin + "/sign-in"));
    expect(error.status).toBe(500);
    expect(error.headers.get("content-security-policy")).toContain("script-src 'none'");
  });

  it("keeps more unavailable to viewers while allowing the session sign-out route", async () => {
    configure();
    const viewer = {
      state: "registered",
      role: "viewer",
      email,
      id: "viewer",
      name: null,
    } as const;
    expect(proxyDecision({ pathname: "/more", serverAction: false }, viewer)).toMatchObject({
      kind: "forbidden_page",
      status: 403,
    });
    const request = new NextRequest(origin + "/sign-out", { method: "POST", headers: { origin } });
    expect((await proxy(request)).headers.get("x-middleware-next")).toBe("1");
  });

  it("lets an unregistered visitor switch accounts without a session", async () => {
    configure();
    const forbidden = await proxy(new NextRequest(origin + "/forbidden?reason=unregistered"));
    expect(forbidden.headers.get("x-middleware-next")).toBe("1");
    const response = await signOut(
      new NextRequest(origin + "/sign-out", { method: "POST", headers: { origin } }),
    );
    expect(response.headers.get("location")).toBe(origin + "/sign-in");
    expect(db.endSignInSession).not.toHaveBeenCalled();
  });

  it("ends the session only for the configured origin", async () => {
    configure();
    const post = (source: string) =>
      signOut(
        new NextRequest(origin + "/sign-out", {
          method: "POST",
          headers: { origin: source, cookie: "__Host-niho_session=test" },
        }),
      );
    expect((await post("https://example.com")).status).toBe(403);
    expect((await post("")).status).toBe(403);
    expect(db.endSignInSession).not.toHaveBeenCalled();
    const response = await post(origin);
    expect(db.endSignInSession).toHaveBeenCalledWith(undefined, "test");
    expect(response.headers.get("location")).toBe(origin + "/sign-in");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});
