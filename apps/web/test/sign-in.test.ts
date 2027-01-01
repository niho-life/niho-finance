import type * as Db from "@niho-finance/db";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SignJWT, UnsecuredJWT } from "jose";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signInMethods } from "../lib/sign-in/config";
import { safeNext } from "../lib/sign-in/next";
import { verifyTicket } from "../lib/sign-in/handoff";
import { proxyDecision, toCurrentUser } from "../lib/authz";
import { actorFromHeaders } from "../lib/actor";
import { proxy } from "../proxy";
import { GET, POST } from "../app/sign-in/handoff/route";
import { POST as signOut } from "../app/sign-out/route";

const db = vi.hoisted(() => ({
  getPrismaClient: vi.fn(),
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
const handoff = { NIHO_FINANCE_APP_URL: origin, NIHO_FINANCE_HANDOFF_SECRET: secret };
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
  vi.clearAllMocks();
});

describe("sign-in settings", () => {
  it("selects the configured methods only", () => {
    expect(signInMethods({}).kind).toBe("local");
    expect(signInMethods({ NIHO_FINANCE_ENV: "prod" }).kind).toBe("disabled");
    expect(signInMethods(iap).kind).toBe("iap");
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
      { ...iap, ...oidc },
      { ...oidc, NIHO_FINANCE_OIDC_CLIENT_ID: undefined },
      { ...handoff, NIHO_FINANCE_HANDOFF_SECRET: "x".repeat(31) },
      { ...oidc, NIHO_FINANCE_APP_URL: undefined },
      { ...handoff, NIHO_FINANCE_APP_URL: "http://example.co.jp" },
      { ...oidc, NIHO_FINANCE_OIDC_EMAIL_CLAIM: "other" },
      ...["common", "organizations", "consumers", "{tenantid}"].map((tenant) => ({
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
      "/%2fexample.co.jp",
      "/%255c",
      "/%61pi/jobs",
    ]) {
      expect(safeNext(value)).toBe("/");
    }
    expect(safeNext("/books?tab=reports")).toBe("/books?tab=reports");
  });

  it("restricts only the first owner of a self-hosted book", () => {
    configure();
    const access = { state: "first_owner" } as const;
    expect(toCurrentUser(email, access).state).toBe("unregistered");
    vi.stubEnv("NIHO_FINANCE_FIRST_OWNER", "Owner@Example.com");
    expect(toCurrentUser(email, access).state).toBe("first_owner");
    expect(toCurrentUser("other@example.com", access).state).toBe("unregistered");
    vi.stubEnv("NIHO_FINANCE_HANDOFF_SECRET", "");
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

  it("accepts only a bounded POST and reports reuse without a credential", async () => {
    configure();
    expect(GET().status).toBe(405);
    const post = (value: string) =>
      POST(
        new Request(origin + "/sign-in/handoff", {
          method: "POST",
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
      expect(result.stdout.includes('method="post" action="' + origin + '/sign-in/handoff"')).toBe(
        true,
      );
      const value = result.stdout.match(/name="ticket" value="([^"]+)"/u)?.[1];
      expect(await verifyTicket(value!, secret, origin)).toMatchObject({
        method: "handoff",
        email,
      });
    });
  }
});

describe("requests", () => {
  it("redirects pages only and checks the registered user on every request", async () => {
    configure();
    const page = new NextRequest(origin + "/books?tab=reports");
    expect((await proxy(page)).headers.get("location")).toBe(
      origin + "/sign-in?next=%2Fbooks%3Ftab%3Dreports",
    );
    const entry = await proxy(new NextRequest(origin + "/sign-in"));
    expect(entry.headers.get("x-middleware-next")).toBe("1");
    expect(entry.headers.get("cache-control")).toBe("no-store");
    expect((await proxy(new NextRequest(origin + "/api/comments"))).status).toBe(401);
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
    expect((await proxy(new NextRequest(origin + "/sign-in"))).status).toBe(500);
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
