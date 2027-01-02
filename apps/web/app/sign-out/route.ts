import { endSignInSession, getPrismaClient } from "@niho-finance/db";
import { NextResponse, type NextRequest } from "next/server";
import { appEnv } from "@/lib/env";
import { canSignOut, signInMethods } from "@/lib/sign-in/config";
import { sessionCookie } from "@/lib/sign-in/session";

export async function POST(request: NextRequest) {
  const config = signInMethods(appEnv());
  if (!canSignOut(config)) return new Response(null, { status: 404 });
  if (request.headers.get("origin") !== config.origin) return new Response(null, { status: 403 });
  if (config.kind === "access")
    return NextResponse.redirect(new URL("/cdn-cgi/access/logout", config.origin), 303);
  const cookie = sessionCookie(config);
  const token = request.cookies.get(cookie.name)?.value;
  if (token) {
    try {
      await endSignInSession(getPrismaClient(), token);
    } catch {
      return new Response("ログアウトできませんでした。もう一度お試しください", { status: 503 });
    }
  }
  const response = NextResponse.redirect(new URL("/sign-in", config.origin), 303);
  response.cookies.set({ ...cookie, value: "", maxAge: 0 });
  return response;
}
