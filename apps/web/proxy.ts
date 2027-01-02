import { randomBytes } from "node:crypto";
import { booksPath } from "@/lib/books-paths";
import {
  booksEnabled,
  acceptUserInvitation,
  getPrismaClient,
  resolveUserAccess,
} from "@niho-finance/db";
import { NextResponse, type NextRequest } from "next/server";
import { actorFromHeaders, ActorError } from "@/lib/actor";
import { proxyDecision, toCurrentUser, type CurrentUser } from "@/lib/authz";
import { embedOrigins, frameHeaders } from "@/lib/embed";
import { appEnv } from "@/lib/env";
import { canSignOut, signInMethods } from "@/lib/sign-in/config";
import { logEvent } from "@/lib/log";
import { firstRequestTiming, type RequestTiming } from "@/lib/startup";
import { resolveNavigation } from "@/lib/navigation-routes";

/*
 * The early refusal of the screens (23-users-and-expenses §3.3), before every page, RSC request,
 * Server Action and route: the actor is verified as `lib/actor.ts` does and looked up once in
 * `app_user`. 未登録 and 閲覧 outside 帳簿 / 書き出し see `/forbidden`; the real checks are in each
 * Server Action and route (`lib/authz.ts`). Node runtime (the Next 16 default): Prisma is used here.
 */

const DATABASE_ERROR = "利用者を確かめられませんでした。しばらくしてから読み込み直してください";

function textResponse(message: string, status: number): NextResponse {
  return new NextResponse(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

function withPolicy(response: NextResponse, policy: Record<string, string>): NextResponse {
  for (const [key, value] of Object.entries(policy)) response.headers.set(key, value);
  return response;
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const path = request.nextUrl.pathname;
  const origins = embedOrigins({
    NIHO_FINANCE_EMBED_ORIGINS: process.env.NIHO_FINANCE_EMBED_ORIGINS,
  });
  let methods;
  try {
    methods = signInMethods(appEnv());
  } catch {
    return withPolicy(
      textResponse("ログインの設定を確認してください", 500),
      frameHeaders(path, origins, "file"),
    );
  }
  const headers = new Headers(request.headers);
  for (const key of [
    "content-security-policy",
    "content-security-policy-report-only",
    "x-nonce",
    "x-own-nonce",
  ])
    headers.delete(key);
  const screen = { nonce: randomBytes(16).toString("base64"), methods, env: process.env };
  let policy = frameHeaders(path, origins, screen);
  const response = await authenticate(request, methods, (target?: URL) => {
    const shown = target?.pathname ?? path;
    if (target) policy = frameHeaders(shown, origins, screen);
    if (shown.startsWith("/own-view/")) headers.set("x-own-nonce", screen.nonce);
    headers.set("Content-Security-Policy", policy["Content-Security-Policy"]!);
    return { headers };
  });
  return withPolicy(response, policy);
}

async function authenticate(
  request: NextRequest,
  methods: ReturnType<typeof signInMethods>,
  render: (target?: URL) => { headers: Headers },
) {
  const path = request.nextUrl.pathname;
  const isEntry = [
    "/sign-in",
    "/sign-in/oidc",
    "/sign-in/callback",
    "/sign-in/handoff",
    "/sign-out",
  ].includes(path);
  if (
    (isEntry && methods.kind === "session") ||
    (path === "/sign-out" && request.method === "POST" && methods.kind === "access")
  ) {
    return NextResponse.next({ request: render(), headers: { "cache-control": "no-store" } });
  }
  // The first requests after a start log how long authentication and the user lookup took (#82).
  const timing = firstRequestTiming(request.nextUrl.pathname);
  const response = await decide(request, timing, methods, render);
  timing?.log();
  return response;
}

async function decide(
  request: NextRequest,
  timing: RequestTiming | null,
  methods: ReturnType<typeof signInMethods>,
  render: (target?: URL) => { headers: Headers },
): Promise<NextResponse> {
  const origin = canSignOut(methods) ? methods.origin : undefined;
  const { legacyTarget, internalTarget } = resolveNavigation(new URL(request.url), request.method);
  let user: CurrentUser | null;
  try {
    const email = await actorFromHeaders(request.headers);
    timing?.mark("iap");
    try {
      const db = getPrismaClient();
      const access = await resolveUserAccess(db, email);
      if (
        request.method === "GET" &&
        access.state === "registered" &&
        access.user.acceptedAt === null
      ) {
        await acceptUserInvitation(db, access.user.id, email);
      }
      user = toCurrentUser(email, access);
      timing?.mark("access");
    } catch (error) {
      // Without the users nothing can be decided: refuse rather than let it through.
      logEvent("ERROR", "proxy.user_lookup_failed", {
        error: origin
          ? "user lookup failed"
          : error instanceof Error
            ? error.message
            : String(error),
      });
      return textResponse(DATABASE_ERROR, 500);
    }
  } catch (error) {
    if (!(error instanceof ActorError)) throw error;
    if (methods.kind === "access") return textResponse(error.message, 401);
    user = null;
  }

  const requested = new URL(request.url);
  const path = requested.pathname;
  const restricted =
    booksPath(requested) ||
    Boolean(internalTarget && booksPath(internalTarget)) ||
    Boolean(legacyTarget && booksPath(legacyTarget));
  const viewer = user?.state === "registered" && user.role === "viewer";
  const externalExport = path === "/export" || path === "/export/download";
  const booksOff = Boolean(
    user &&
    user.state !== "unregistered" &&
    (restricted || viewer || externalExport) &&
    !(await booksEnabled(getPrismaClient())),
  );
  const decision = proxyDecision(
    {
      booksOff,
      // Check the destination's role before redirecting an old URL. Canonical rewrites below keep
      // their requested pathname, so 閲覧 is allowed into 帳簿 while work screens stay refused.
      pathname:
        legacyTarget?.searchParams.get("action") === "import" ||
        (request.nextUrl.pathname === "/books" &&
          request.nextUrl.searchParams.get("action") === "import")
          ? "/imports"
          : (legacyTarget?.pathname ?? request.nextUrl.pathname),
      searchParams: legacyTarget?.searchParams ?? request.nextUrl.searchParams,
      signInNext:
        methods.kind === "session" && request.method === "GET"
          ? request.nextUrl.pathname + request.nextUrl.search
          : undefined,
      serverAction: request.method === "POST" && request.headers.has("next-action"),
    },
    user,
  );
  if (decision.kind === "redirect" && decision.location === "/books?tab=reports" && booksOff)
    return NextResponse.redirect(new URL("/actions", origin ?? request.url));
  if (decision.kind === "next" && ((restricted && booksOff) || (!booksOff && externalExport)))
    return textResponse("この画面は開けません", 404);
  switch (decision.kind) {
    case "next": {
      if (legacyTarget) {
        if (methods.kind === "access") {
          return NextResponse.redirect(
            new URL(legacyTarget.pathname + legacyTarget.search, methods.origin),
          );
        }
        return NextResponse.redirect(legacyTarget);
      }
      if (internalTarget)
        return NextResponse.rewrite(internalTarget, { request: render(internalTarget) });
      return NextResponse.next({ request: render() });
    }
    case "redirect":
      return NextResponse.redirect(new URL(decision.location, origin ?? request.url));
    case "forbidden_page": {
      // The page is drawn with 200: Next renders a rewritten page with its own status. The refusal is
      // the page itself (nothing of the requested page is rendered); Server Actions and APIs get the
      // status (`refuse`).
      const target = new URL("/forbidden", origin ?? request.url);
      target.searchParams.set("reason", decision.reason);
      if (origin && decision.reason === "unregistered" && request.method === "GET") {
        return NextResponse.redirect(target);
      }
      // Behind a proxy the public origin can differ from the request's: rewriting to it would fetch
      // the page through the entrance again.
      return NextResponse.rewrite(new URL(target.pathname + target.search, request.url), {
        request: render(target),
        status: decision.status,
      });
    }
    case "refuse":
      if (path.startsWith("/api/own/")) {
        const { ownDenial } = await import("./lib/own/problem");
        return ownDenial(decision.status);
      }
      return textResponse(decision.message, decision.status);
  }
}

export const config = {
  // Not the build's files, the health check or the jobs (S4 authenticates those). Nor the home-screen
  // app's static files (10 §1.1: sw.js, the manifest, 接続がない画面, the icons): they hold nothing
  // of the books and IAP decides who reaches them; here 閲覧 would get 403 and every one a DB lookup.
  matcher: [
    "/((?!_next/|api/health|api/jobs/|favicon\\.ico|sw\\.js$|app\\.webmanifest$|offline\\.html$|icons/|branding/logo$).*)",
  ],
};
