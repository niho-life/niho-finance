import { AI_CLIENTS, aiCaller, aiEnabled, reserveAiRead } from "@niho-finance/db";
import type { PublicRoute } from "../operation";
import { RateLimit } from "../rate-limit";
import { authorizationMetadata, metadataPath, resourceMetadata, tokenResponse } from "../oauth";
import { mcp } from "../mcp";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => ({
  status,
  body: JSON.stringify(body),
  headers: { "Content-Type": "application/json", ...headers },
});
function route(name: string, path: string, method: string): PublicRoute {
  return {
    name,
    path,
    methods: [method],
    open(db, { apiOrigin, appUrl, wrongAiTokens: wrong }) {
      const calls = new RateLimit(60);
      const handle: ReturnType<PublicRoute["open"]> = async (
        request,
        source,
        now,
        onError,
      ): Promise<{ status: number; body?: string; headers?: Record<string, string> }> => {
        if (!apiOrigin || !(await aiEnabled(db, apiOrigin))) return { status: 404 };
        if (request.method !== method) return { status: 405, headers: { Allow: method } };
        const origin = request.headers.get("origin");
        if (origin !== null && !AI_CLIENTS.some((c) => origin === "https://" + c.host))
          return { status: 403 };
        const issuer = new URL(apiOrigin).origin;
        if (path === metadataPath) return json(resourceMetadata(issuer));
        if (path === "/.well-known/oauth-authorization-server")
          return appUrl ? json(authorizationMetadata(issuer, appUrl)) : { status: 404 };
        const retry = wrong.retryAfter(source, now);
        if (retry !== null) return { status: 429, headers: { "Retry-After": String(retry) } };
        wrong.add(source);
        if (path === "/oauth/token") {
          const result = await tokenResponse(db, request, now, issuer);
          if (result.status === 200) wrong.remove(source, now);
          return json(result.body, result.status, { Pragma: "no-cache" });
        }
        const token = /^Bearer +([A-Za-z0-9_-]{43})$/i.exec(
          request.headers.get("authorization") ?? "",
        )?.[1];
        const caller = token ? await aiCaller(db, token, now, issuer) : null;
        if (!caller)
          return {
            status: 401,
            headers: {
              "WWW-Authenticate":
                'Bearer resource_metadata="' + issuer + metadataPath + '", scope="read"',
            },
          };
        wrong.remove(source, now);
        const id = caller.connection.id;
        const result = await mcp(
          db,
          request,
          caller,
          now,
          appUrl,
          async () => {
            if (calls.retryAfter(id, now) !== null) return false;
            calls.add(id);
            return reserveAiRead(db, id, now);
          },
          onError,
        );
        return result.body === null ? { status: result.status } : json(result.body, result.status);
      };
      return handle;
    },
  };
}
export const ai = [
  route("ai.resource", metadataPath, "GET"),
  route("ai.authorization", "/.well-known/oauth-authorization-server", "GET"),
  route("ai.token", "/oauth/token", "POST"),
  route("ai.mcp", "/mcp", "POST"),
] as const;
