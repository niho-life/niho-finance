import { getPrismaClient, resolveUserAccess } from "@niho-finance/db";
import { NextResponse, type NextRequest } from "next/server";
import { actorFromHeaders, ActorError } from "@/lib/actor";
import { proxyDecision, toCurrentUser, type CurrentUser } from "@/lib/authz";
import { logEvent } from "@/lib/log";
import { firstRequestTiming, type RequestTiming } from "@/lib/startup";
import { resolveNavigation } from "@/lib/navigation-routes";

/*
 * The early refusal of the screens (23-users-and-expenses §3.3), before every page, RSC request,
 * Server Action and route: the actor is verified as `lib/actor.ts` does (IAP) and looked up once in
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

export async function proxy(request: NextRequest): Promise<NextResponse> {
  // The first requests after a start log how long the IAP check and the user lookup took (#82).
  const timing = firstRequestTiming(request.nextUrl.pathname);
  const response = await decide(request, timing);
  timing?.log();
  return response;
}

async function decide(request: NextRequest, timing: RequestTiming | null): Promise<NextResponse> {
  // A rewrite can pass through the proxy again. Keep the destination's page
  // from redirecting back to its canonical URL on that pass.
  const { legacyTarget, internalTarget } = resolveNavigation(
    request.nextUrl,
    request.method,
    request.headers.get("x-niho-internal-destination"),
  );
  let user: CurrentUser | null;
  try {
    const email = await actorFromHeaders(request.headers);
    timing?.mark("iap");
    try {
      user = toCurrentUser(email, await resolveUserAccess(getPrismaClient(), email));
      timing?.mark("access");
    } catch (error) {
      // Without the users nothing can be decided: refuse rather than let it through.
      logEvent("ERROR", "proxy.user_lookup_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return textResponse(DATABASE_ERROR, 500);
    }
  } catch (error) {
    if (!(error instanceof ActorError)) throw error;
    user = null;
  }

  const decision = proxyDecision(
    {
      // Check the destination's role before redirecting an old URL. Canonical rewrites below keep
      // their requested pathname, so 閲覧 is allowed into 帳簿 while work screens stay refused.
      pathname:
        legacyTarget?.searchParams.get("action") === "import" ||
        (request.nextUrl.pathname === "/books" &&
          request.nextUrl.searchParams.get("action") === "import")
          ? "/imports"
          : (legacyTarget?.pathname ?? request.nextUrl.pathname),
      searchParams: legacyTarget?.searchParams ?? request.nextUrl.searchParams,
      serverAction: request.method === "POST" && request.headers.has("next-action"),
    },
    user,
  );
  switch (decision.kind) {
    case "next": {
      if (legacyTarget) return NextResponse.redirect(legacyTarget);
      if (internalTarget) {
        const headers = new Headers(request.headers);
        headers.set("x-niho-internal-destination", internalTarget.pathname);
        return NextResponse.rewrite(internalTarget, { request: { headers } });
      }
      return NextResponse.next();
    }
    case "redirect":
      return NextResponse.redirect(new URL(decision.location, request.url));
    case "forbidden_page": {
      // The page is drawn with 200: Next renders a rewritten page with its own status. The refusal is
      // the page itself (nothing of the requested page is rendered); Server Actions and APIs get the
      // status (`refuse`).
      const target = new URL("/forbidden", request.url);
      target.searchParams.set("reason", decision.reason);
      return NextResponse.rewrite(target, { status: decision.status });
    }
    case "refuse":
      return textResponse(decision.message, decision.status);
  }
}

export const config = {
  // Not the build's files, the health check or the jobs (S4 authenticates those). Nor the home-screen
  // app's static files (10 §1.1: sw.js, the manifest, 接続がない画面, the icons): they hold nothing
  // of the books and IAP decides who reaches them; here 閲覧 would get 403 and every one a DB lookup.
  matcher: [
    "/((?!_next/|api/health|api/jobs/|favicon\\.ico|sw\\.js$|app\\.webmanifest$|offline\\.html$|icons/).*)",
  ],
};
