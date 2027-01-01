import { NextResponse, type NextRequest } from "next/server";
import { appEnv } from "@/lib/env";
import { signInMethods } from "@/lib/sign-in/config";
import { flowCookieName, flowSeconds, startOidc } from "@/lib/sign-in/oidc";
import { failure, sessionCookie } from "@/lib/sign-in/session";

export async function GET(request: NextRequest) {
  const config = signInMethods(appEnv());
  if (config.kind !== "session" || !config.oidc) return new Response(null, { status: 404 });
  try {
    const { url, state, value } = await startOidc(
      config.oidc,
      config.origin,
      request.nextUrl.searchParams.get("next"),
    );
    const response = NextResponse.redirect(url);
    response.cookies.set({
      ...sessionCookie(config, flowCookieName(state)),
      value,
      maxAge: flowSeconds,
    });
    return response;
  } catch {
    return failure(config, "invalid");
  }
}
