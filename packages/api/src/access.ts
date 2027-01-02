import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export const ACCESS_ASSERTION_HEADER = "Cf-Access-Jwt-Assertion";

export function validAccessTeam(team: string | undefined): team is string {
  return !!team && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(team);
}

export function validAccessAudience(audience: string | undefined): audience is string {
  return !!audience && /^[a-zA-Z0-9]{64}$/.test(audience);
}

export interface AccessConfig {
  team: string;
  audience: string;
  getKey?: JWTVerifyGetKey;
}

let cached: { issuer: string; keys: JWTVerifyGetKey } | undefined;

function remoteKeys(issuer: string) {
  if (cached?.issuer !== issuer) {
    cached = { issuer, keys: createRemoteJWKSet(new URL(issuer + "/cdn-cgi/access/certs")) };
  }
  return cached.keys;
}

async function verify(headers: Headers, config: AccessConfig, screen: boolean) {
  const token = headers.get(ACCESS_ASSERTION_HEADER);
  if (!token || !validAccessTeam(config.team) || !validAccessAudience(config.audience))
    throw new Error("Invalid Access assertion");
  const issuer = `https://${config.team}.cloudflareaccess.com`;
  const { payload } = await jwtVerify(token, config.getKey ?? remoteKeys(issuer), {
    algorithms: ["RS256"],
    issuer,
    audience: config.audience,
    requiredClaims: screen ? ["exp", "iat", "nbf"] : ["exp", "iat"],
    clockTolerance: 30,
  });
  if (payload.type !== "app" || Number(payload.iat) > Date.now() / 1000 + 30)
    throw new Error("Invalid Access assertion");
  return payload;
}

export async function verifyAccessUser(headers: Headers, config: AccessConfig): Promise<string> {
  const { sub, email } = await verify(headers, config, true);
  if (!sub?.trim() || typeof email !== "string" || !email.trim())
    throw new Error("Invalid Access user");
  return email.trim().toLowerCase();
}

export async function verifyAccessService(headers: Headers, config: AccessConfig): Promise<void> {
  const payload = await verify(headers, config, false);
  if (payload.email || typeof payload.common_name !== "string" || !payload.common_name.trim())
    throw new Error("Invalid Access service");
}
