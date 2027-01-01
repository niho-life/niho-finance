import type * as Db from "@niho-finance/db";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET as start } from "../app/sign-in/oidc/route";
import { GET as callback } from "../app/sign-in/callback/route";

const createSignInSession = vi.hoisted(() => vi.fn());
vi.mock("@niho-finance/db", async (load) => ({
  ...(await load<typeof Db>()),
  createSignInSession,
  getPrismaClient: () => ({}),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("checks the code exchange and ID token, and clears the flow cookie on every return", async () => {
  const origin = "https://example.co.jp";
  const issuer = origin + "/tenant";
  const email = "owner@example.com";
  const clientId = "client";
  vi.stubEnv("NIHO_FINANCE_IAP_AUDIENCE", "");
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
  expect(cookie).toMatch(/__Host-niho_oidc=.*Max-Age=600; Secure; HttpOnly; SameSite=lax/iu);
  const state = params.get("state")!;
  nonce = params.get("nonce")!;
  const finish = async (returnedState = state) => {
    const result = await callback(
      new NextRequest(origin + "/sign-in/callback?code=code&state=" + returnedState, {
        headers: { cookie: cookie.split(";")[0]! },
      }),
    );
    expect(result.headers.get("set-cookie")).toContain("__Host-niho_oidc=; Path=/; Max-Age=0");
    return result.headers.get("location");
  };
  const invalid = origin + "/sign-in?reason=invalid";
  expect(await finish("wrong")).toBe(invalid);
  expect(exchanges).toBe(0);
  nonce = "wrong";
  expect(await finish()).toBe(invalid);
  nonce = params.get("nonce")!;
  verified = false;
  expect(await finish()).toBe(invalid);
  expect(createSignInSession).not.toHaveBeenCalled();
  createSignInSession.mockResolvedValue({ token: "session", expiresAt: new Date() });
  vi.stubEnv("NIHO_FINANCE_OIDC_EMAIL_CLAIM", "preferred_username");
  expect(await finish()).toBe(origin + "/me");
  expect(createSignInSession).toHaveBeenCalledWith({}, { method: "oidc", email });
  expect(await (await import("openid-client")).calculatePKCECodeChallenge(verifier)).toBe(
    params.get("code_challenge"),
  );
  vi.stubEnv("NIHO_FINANCE_OIDC_EMAIL_CLAIM", "");
  verified = true;
  expect(await finish()).toBe(origin + "/me");
  expect(discoveries).toBe(2);
  vi.useFakeTimers({ now: Date.now() + 601_000 });
  expect(await finish()).toBe(origin + "/sign-in?reason=expired");
});
