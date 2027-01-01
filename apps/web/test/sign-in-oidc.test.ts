import type * as Db from "@niho-finance/db";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET as start } from "../app/sign-in/oidc/route";
import { GET as callback } from "../app/sign-in/callback/route";

const createSignInSession = vi.hoisted(() => vi.fn());
const resolveUserAccess = vi.hoisted(() => vi.fn());
const endSignInSession = vi.hoisted(() => vi.fn());
vi.mock("@niho-finance/db", async (load) => ({
  ...(await load<typeof Db>()),
  createSignInSession,
  resolveUserAccess,
  endSignInSession,
  lockSettings: vi.fn(),
  runInTransaction: (_db: unknown, work: (tx: object) => unknown) => work({}),
  getPrismaClient: () => ({}),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("checks the code exchange and ID token, and clears the flow cookie on every return", async () => {
  const origin = "https://example.co.jp";
  const tenant = "12345678-1234-1234-1234-123456789abc";
  const issuer = "https://login.microsoftonline.com/" + tenant + "/v2.0";
  let tid: string | undefined = tenant;
  const email = "owner@example.com";
  const clientId = "client";
  vi.stubEnv("NIHO_FINANCE_IAP_AUDIENCE", "");
  vi.stubEnv("NIHO_FINANCE_FIRST_OWNER", email);
  resolveUserAccess.mockResolvedValue({ state: "first_owner" });
  vi.stubEnv("NIHO_FINANCE_APP_URL", origin);
  vi.stubEnv("NIHO_FINANCE_OIDC_ISSUER", issuer);
  vi.stubEnv("NIHO_FINANCE_OIDC_CLIENT_ID", clientId);
  vi.stubEnv("NIHO_FINANCE_OIDC_CLIENT_SECRET", "secret");
  vi.stubEnv("NIHO_FINANCE_OIDC_EMAIL_CLAIM", "");
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const key = await exportJWK(publicKey);
  let discoveries = 0;
  let exchanges = 0;
  let nonce = "";
  let verified = true;
  let verifier = "";
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    if (url === issuer + "/.well-known/openid-configuration") {
      discoveries++;
      if (discoveries === 1) return new Response(null, { status: 503 });
      return Response.json({
        issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/keys",
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
      });
    }
    if (url === issuer + "/keys") return Response.json({ keys: [{ ...key, kid: "key" }] });
    if (url !== issuer + "/token") throw new Error("Unexpected endpoint");
    exchanges++;
    verifier = (options.body as URLSearchParams).get("code_verifier") ?? "";
    const id_token = await new SignJWT({
      email,
      email_verified: verified,
      tid,
      preferred_username: email,
      nonce,
    })
      .setProtectedHeader({ alg: "RS256", kid: "key" })
      .setIssuer(issuer)
      .setAudience(clientId)
      .setSubject("user")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    return Response.json({ access_token: "access", token_type: "Bearer", id_token });
  });
  vi.stubGlobal("fetch", fetch);
  const request = new NextRequest(origin + "/sign-in/oidc?next=%2Fme");
  expect((await start(request)).headers.get("location")).toBe(origin + "/sign-in?reason=invalid");
  const response = await start(request);
  const redirect = new URL(response.headers.get("location")!);
  const params = redirect.searchParams;
  expect(redirect.origin + redirect.pathname).toBe(issuer + "/authorize");
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(params.get("prompt")).toBe("select_account");
  expect(params.get("redirect_uri")).toBe(origin + "/sign-in/callback");
  const cookie = response.headers.get("set-cookie")!;
  expect(cookie).toMatch(/__Host-niho_oidc_[\w-]+=.*Max-Age=600; Secure; HttpOnly; SameSite=lax/iu);
  const state = params.get("state")!;
  nonce = params.get("nonce")!;
  const second = await start(new NextRequest(origin + "/sign-in/oidc?next=%2Fbooks"));
  const secondParams = new URL(second.headers.get("location")!).searchParams;
  const secondState = secondParams.get("state")!;
  expect(secondState).not.toBe(state);
  const secondCookie = second.headers.get("set-cookie")!.split(";")[0]!;
  expect(secondCookie).toContain("__Host-niho_oidc_" + secondState + "=");
  const both = cookie.split(";")[0] + "; " + secondCookie;
  const finish = async (returnedState = state, cookies = both) => {
    const result = await callback(
      new NextRequest(origin + "/sign-in/callback?code=code&state=" + returnedState, {
        headers: { cookie: cookies },
      }),
    );
    const cleared = result.headers.get("set-cookie")!;
    expect(cleared).toContain("__Host-niho_oidc_" + returnedState + "=; Path=/; Max-Age=0");
    expect(cleared).not.toContain(
      "__Host-niho_oidc_" + (returnedState === state ? secondState : state) + "=",
    );
    return result.headers.get("location");
  };
  const invalid = origin + "/sign-in?reason=invalid";
  expect(await finish("wrong", both.replace(state, "wrong"))).toBe(invalid);
  expect(await finish("unknown")).toBe(origin + "/sign-in?reason=expired");
  expect(exchanges).toBe(0);
  nonce = "wrong";
  expect(await finish()).toBe(invalid);
  nonce = params.get("nonce")!;
  verified = false;
  expect(await finish()).toBe(invalid);
  expect(createSignInSession).not.toHaveBeenCalled();
  createSignInSession.mockResolvedValue({ token: "session", expiresAt: new Date() });
  vi.stubEnv("NIHO_FINANCE_OIDC_EMAIL_CLAIM", "preferred_username");
  for (tid of [undefined, "00000000-0000-0000-0000-000000000000"]) {
    expect(await finish()).toBe(invalid);
  }
  tid = tenant;
  resolveUserAccess.mockResolvedValueOnce({ state: "unregistered" });
  const previous = "x".repeat(43);
  expect(await finish(state, both + "; __Host-niho_session=" + previous)).toBe(
    origin + "/forbidden?reason=unregistered",
  );
  expect(endSignInSession).toHaveBeenCalledWith({}, previous);
  expect(createSignInSession).not.toHaveBeenCalled();
  expect(await finish()).toBe(origin + "/me");
  expect(createSignInSession).toHaveBeenCalledWith({}, { method: "oidc", email });
  expect(await (await import("openid-client")).calculatePKCECodeChallenge(verifier)).toBe(
    params.get("code_challenge"),
  );
  vi.stubEnv("NIHO_FINANCE_OIDC_EMAIL_CLAIM", "email");
  verified = true;
  tid = undefined;
  expect(await finish()).toBe(invalid);
  vi.stubEnv("NIHO_FINANCE_OIDC_EMAIL_CLAIM", "");
  expect(await finish()).toBe(origin + "/me");
  nonce = secondParams.get("nonce")!;
  expect(await finish(secondState, secondCookie)).toBe(origin + "/books");
  expect(discoveries).toBe(2);
  vi.useFakeTimers({ now: Date.now() + 601_000 });
  expect(await finish()).toBe(origin + "/sign-in?reason=expired");
});
