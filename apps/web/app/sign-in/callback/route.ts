import type { NextRequest } from "next/server";
import { appEnv } from "@/lib/env";
import { signInMethods } from "@/lib/sign-in/config";
import { finishOidc, flowCookieName } from "@/lib/sign-in/oidc";
import { signIn } from "@/lib/sign-in/complete";
import { failure, sessionCookie } from "@/lib/sign-in/session";

export async function GET(request: NextRequest) {
  const config = signInMethods(appEnv());
  if (config.kind !== "session" || !config.oidc) return new Response(null, { status: 404 });
  const state = request.nextUrl.searchParams.get("state");
  if (!state || !/^[A-Za-z0-9_-]{1,128}$/u.test(state)) return failure(config, "invalid");
  const cookie = sessionCookie(config, flowCookieName(state));
  let response;
  try {
    const result = await finishOidc(
      config.oidc,
      config.origin,
      request.nextUrl.search,
      request.cookies.get(cookie.name)?.value,
    );
    response =
      typeof result === "string"
        ? failure(config, result)
        : await signIn(
            request.headers,
            config,
            { method: "oidc", email: result.email },
            result.next,
          );
  } catch {
    response = failure(config, "invalid");
  }
  response.cookies.set({ ...cookie, value: "", maxAge: 0 });
  return response;
}
