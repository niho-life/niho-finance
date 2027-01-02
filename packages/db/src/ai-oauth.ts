import { createHash, timingSafeEqual } from "node:crypto";

export const AI_CLIENTS = [
  {
    name: "Claude",
    client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    host: "claude.ai",
  },
  {
    name: "ChatGPT",
    client_id: "https://chatgpt.com/oauth/client.json",
    redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
    host: "chatgpt.com",
  },
] as const;
export type AiQuery = URLSearchParams | Record<string, string | string[] | undefined>;

export function aiResource(origin = process.env.NIHO_FINANCE_API_ORIGIN) {
  if (!origin) return null;
  const url = new URL(origin);
  return url.origin + "/mcp";
}

export function matchesPkce(verifier: string, challenge: string) {
  return (
    /^[a-zA-Z0-9._~-]{43,128}$/.test(verifier) &&
    /^[a-zA-Z0-9_-]{43}$/.test(challenge) &&
    timingSafeEqual(
      Buffer.from(createHash("sha256").update(verifier).digest("base64url")),
      Buffer.from(challenge),
    )
  );
}

/** `read` is the only scope. One left out means it; others beside it are not given (RFC 6749 §3.3). */
export const readsOnly = (scope: string | null) =>
  scope === null || scope.split(" ").includes("read");

type Checked =
  | { error: string; url?: string; client?: never }
  | {
      client: (typeof AI_CLIENTS)[number];
      resource: string;
      challenge: string;
      reply: (key: "code" | "error", value: string) => string;
    };
export function checkAiQuery(query: AiQuery, origin?: string): Checked {
  const params = new URLSearchParams();
  if (query instanceof URLSearchParams) query.forEach((v, k) => params.append(k, v));
  else
    for (const [key, value] of Object.entries(query))
      for (const item of Array.isArray(value) ? value : [value])
        if (typeof item === "string") params.append(key, item);
  const client = AI_CLIENTS.find(
    (c) => c.client_id === params.get("client_id") && c.redirect_uri === params.get("redirect_uri"),
  );
  const resource = aiResource(origin);
  const error = "この要求を受け付けられません";
  if (
    !client ||
    !resource ||
    params.getAll("client_id").length !== 1 ||
    params.getAll("redirect_uri").length !== 1
  )
    return { error };
  const state = params.get("state");
  const challenge = params.get("code_challenge") ?? "";
  const reply = (key: "code" | "error", value: string) => {
    const url = new URL(client.redirect_uri);
    url.searchParams.set(key, value);
    if (state && state.length <= 1000 && params.getAll("state").length === 1)
      url.searchParams.set("state", state);
    url.searchParams.set("iss", new URL(resource).origin);
    return url.href;
  };
  const fail = (value: string) => ({ error, url: reply("error", value) });
  if (
    new Set(params.keys()).size !== params.size ||
    !state ||
    state.length > 1000 ||
    !/^[a-zA-Z0-9_-]{43}$/.test(challenge) ||
    params.get("code_challenge_method") !== "S256" ||
    params.get("resource") !== resource
  )
    return fail("invalid_request");
  if (params.get("response_type") !== "code") return fail("unsupported_response_type");
  if (!readsOnly(params.get("scope"))) return fail("invalid_scope");
  return { client, resource, challenge, reply };
}
