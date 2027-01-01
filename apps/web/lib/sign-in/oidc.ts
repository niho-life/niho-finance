import * as client from "openid-client";
import { z } from "zod";
import type { SessionConfig } from "./config";
import { safeNext } from "./next";
import { signInEmailClaim } from "./session";

type Provider = NonNullable<SessionConfig["oidc"]>;
// Next bundles the start and callback routes separately.
const processCache = globalThis as typeof globalThis & {
  __nihoFinanceOidc?: Promise<client.Configuration>;
};

function provider(oidc: Provider) {
  processCache.__nihoFinanceOidc ??= client
    .discovery(oidc.issuer, oidc.clientId, oidc.clientSecret, undefined, {
      execute: [client.enableNonRepudiationChecks],
    })
    .catch((error: unknown) => {
      processCache.__nihoFinanceOidc = undefined;
      throw error;
    });
  return processCache.__nihoFinanceOidc;
}

const pending = z.object({
  state: z.string().min(1),
  nonce: z.string().min(1),
  verifier: z.string().min(1),
  next: z.string(),
  expires: z.number(),
});

export const flowSeconds = 600;

export function flowCookieName(state: string) {
  return "niho_oidc_" + state;
}

export async function startOidc(oidc: Provider, origin: string, next: unknown) {
  const config = await provider(oidc);
  const flow = {
    state: client.randomState(),
    nonce: client.randomNonce(),
    verifier: client.randomPKCECodeVerifier(),
    next: safeNext(next),
    expires: Date.now() + flowSeconds * 1000,
  };
  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: origin + "/sign-in/callback",
    scope: "openid email profile",
    response_type: "code",
    prompt: "select_account",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
    code_challenge_method: "S256",
  });
  return { url, state: flow.state, value: Buffer.from(JSON.stringify(flow)).toString("base64url") };
}

export async function finishOidc(
  oidc: Provider,
  origin: string,
  query: string,
  value: string | undefined,
) {
  if (!value) return "expired";
  const flow = pending.parse(JSON.parse(Buffer.from(value, "base64url").toString()));
  if (flow.expires <= Date.now()) return "expired";
  const callback = new URL("/sign-in/callback", origin);
  callback.search = query;
  const tokens = await client.authorizationCodeGrant(await provider(oidc), callback, {
    expectedState: flow.state,
    expectedNonce: flow.nonce,
    pkceCodeVerifier: flow.verifier,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (!claims || (!oidc.preferredUsername && claims.email_verified !== true)) return "invalid";
  if (oidc.tenant && (typeof claims.tid !== "string" || claims.tid.toLowerCase() !== oidc.tenant))
    return "invalid";
  const email = signInEmailClaim(oidc.preferredUsername ? claims.preferred_username : claims.email);
  return { email, next: flow.next };
}
