import { AI_CLIENTS, exchangeAiCode, readsOnly, refreshAiToken, type Db } from "@niho-finance/db";
import { readBytes } from "./read-bytes";

export const metadataPath = "/.well-known/oauth-protected-resource/mcp";
export function resourceMetadata(issuer: string) {
  return {
    resource: issuer + "/mcp",
    authorization_servers: [issuer],
    scopes_supported: ["read"],
    bearer_methods_supported: ["header"],
  };
}
export function authorizationMetadata(issuer: string, appUrl: string) {
  return {
    issuer,
    authorization_endpoint: new URL("/connect/ai", appUrl).href,
    token_endpoint: issuer + "/oauth/token",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: ["read"],
  };
}

export async function tokenResponse(db: Db, request: Request, now: Date, issuer: string) {
  const fail = (error: string) => ({ status: 400, body: { error } });
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (
    type !== "application/x-www-form-urlencoded" ||
    request.headers.has("authorization") ||
    new URL(request.url).search
  )
    return fail("invalid_request");
  let form: URLSearchParams;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await readBytes(request, 1 / 64));
    if (/%(?![0-9a-f]{2})/i.test(text)) return fail("invalid_request");
    form = new URLSearchParams(text);
  } catch {
    return fail("invalid_request");
  }
  if (new Set(form.keys()).size !== form.size || form.has("client_secret"))
    return fail("invalid_request");
  const grant = form.get("grant_type"),
    client_id = form.get("client_id"),
    resource = form.get("resource");
  if (!grant || !client_id || !resource) return fail("invalid_request");
  if (!AI_CLIENTS.some((c) => c.client_id === client_id)) return fail("invalid_client");
  if (!readsOnly(form.get("scope"))) return fail("invalid_scope");
  if (grant !== "authorization_code" && grant !== "refresh_token")
    return fail("unsupported_grant_type");
  const code = form.get("code"),
    code_verifier = form.get("code_verifier"),
    redirect_uri = form.get("redirect_uri");
  const refresh_token = form.get("refresh_token");
  if (grant === "authorization_code" ? !code || !code_verifier || !redirect_uri : !refresh_token)
    return fail("invalid_request");
  const result =
    grant === "authorization_code"
      ? await exchangeAiCode(
          db,
          {
            client_id,
            resource,
            code: code!,
            code_verifier: code_verifier!,
            redirect_uri: redirect_uri!,
          },
          now,
          issuer,
        )
      : await refreshAiToken(
          db,
          { client_id, resource, refresh_token: refresh_token! },
          now,
          issuer,
        );
  return result ? { status: 200, body: result } : fail("invalid_grant");
}
