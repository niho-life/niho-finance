import {
  canHandlePayroll,
  canHandleCustomers,
  canHandleDealProfit,
  canReviewHours,
  canWriteHours,
  canSetHourRate,
  HOURS_ACCESS_MESSAGE,
  DEAL_PROFIT_ACCESS_MESSAGE,
  CUSTOMER_ACCESS_MESSAGE,
  getPrismaClient,
  EMPLOYEE_CANNOT_OPEN_MESSAGE,
  OWNER_ONLY_MESSAGE,
  registerFirstOwner,
  resolveUserAccess,
  roleAtLeast,
  SettingsError,
  UNREGISTERED_USER_MESSAGE,
  VIEWER_CANNOT_WRITE_MESSAGE,
  type UserAccess,
  type UserRole,
} from "@niho-finance/db";
import { cache } from "react";
import { redirect } from "next/navigation";
import { toActionError } from "./action-result";
import type { ActionError } from "./action-types";
import { actor, ActorError } from "./actor";
import { appEnv } from "./env";
import { canSignOut, signInMethods } from "./sign-in/config";
import { safeNext } from "./sign-in/next";
import { logEvent } from "./log";

/*
 * Authorization (23-users-and-expenses §1–§3): the actor (`lib/actor.ts`, the verified email)
 * is matched with `User` (`resolveUserAccess`), and every Server Action and route checks the role
 * it needs before validating its input or reading anything. A refusal writes nothing (the audit log
 * does not grow); Cloud Logging gets `authz.denied` with the role, never the email. On a book
 * without users the eligible first owner is registered on the first authorized write.
 * `proxy.ts` refuses the screens early with the same rules; the checks here are the real ones.
 */

export async function payrollVisibility() {
  const user = await currentUser();
  return { payrollDetail: user.state !== "unregistered" && canHandlePayroll(user) };
}

export type MinimumRole =
  UserRole | "payroll" | "customers" | "dealProfit" | "hours" | "hourRate" | "library" | "ai";

/** Why a request was refused: the viewer's role, an 管理者-only operation, or no user at all. */
export type ForbiddenReason =
  | "hours"
  | "dealProfit"
  | "customers"
  | "payroll"
  | "viewer"
  | "owner_only"
  | "unregistered"
  | "employee";

const FORBIDDEN_MESSAGES: Readonly<Record<ForbiddenReason, string>> = {
  hours: HOURS_ACCESS_MESSAGE,
  customers: CUSTOMER_ACCESS_MESSAGE,
  dealProfit: DEAL_PROFIT_ACCESS_MESSAGE,
  payroll: "給与を扱う権限がありません。管理者に確認してください",
  viewer: VIEWER_CANNOT_WRITE_MESSAGE,
  employee: EMPLOYEE_CANNOT_OPEN_MESSAGE,
  owner_only: OWNER_ONLY_MESSAGE,
  unregistered: UNREGISTERED_USER_MESSAGE,
};

/** A refused request (23 §3.1). `toActionError` turns it into `{ ok: false, error }`. */
export class ForbiddenError extends ActorError {
  readonly reason: ForbiddenReason;

  constructor(reason: ForbiddenReason) {
    super(FORBIDDEN_MESSAGES[reason]);
    this.name = "ForbiddenError";
    this.reason = reason;
  }
}

export type CurrentUser =
  | {
      email: string;
      role: UserRole;
      name: string | null;
      id?: string;
      employeeId?: string | null;
      managerId?: string | null;
      customerAccess?: boolean;
      payrollAccess?: boolean;
      payrollOnly?: boolean;
      /** `first_owner`: no user at all yet; 管理者 until the first write registers them. */
      state: "registered" | "first_owner";
    }
  | { email: string; state: "unregistered" };

/** The user of the access `resolveUserAccess` found for `email`. */
export function toCurrentUser(email: string, access: UserAccess): CurrentUser {
  switch (access.state) {
    case "registered":
      return {
        email,
        role: access.user.role,
        name: access.user.name,
        id: access.user.id,
        employeeId: access.user.employeeId,
        managerId: access.user.managerId,
        customerAccess: access.user.customerAccess,
        payrollAccess: access.user.payrollAccess,
        payrollOnly: access.payrollOnly && access.user.role === "employee",
        state: "registered",
      };
    case "first_owner": {
      const methods = signInMethods(appEnv());
      if (canSignOut(methods) && methods.firstOwner !== email.trim().toLowerCase()) {
        return { email, state: "unregistered" };
      }
      return { email, role: "owner", name: null, state: "first_owner" };
    }
    case "unregistered":
      return { email, state: "unregistered" };
  }
}

/** The current request's user, once per request. Throws `ActorError` when the actor is unknown. */
async function readCurrentUser(): Promise<CurrentUser> {
  const email = await actor();
  return toCurrentUser(email, await resolveUserAccess(getPrismaClient(), email));
}

export const currentUser = cache(readCurrentUser);

function deny(minimum: MinimumRole, role: UserRole | null, reason: ForbiddenReason): never {
  logEvent("WARNING", "authz.denied", { minimum, role, reason });
  throw new ForbiddenError(reason);
}

/**
 * Lets the request through when the user's role is at least `minimum` (owner > accountant >
 * viewer) and returns the actor's email; throws `ForbiddenError` otherwise. A first owner is
 * registered here (`user.create`, 「最初の利用者を管理者として登録」) before anything else is written.
 */
export async function authorize(
  minimum: MinimumRole,
  options: { registerFirstOwner?: boolean; allowPayrollOnly?: boolean } = {},
): Promise<string> {
  const user = await currentUser();
  if (user.state === "unregistered") deny(minimum, null, "unregistered");
  if (minimum === "library" || minimum === "ai") {
    if (user.state !== "registered" || !user.id || user.payrollOnly)
      deny(minimum, user.role, "employee");
  } else if (minimum === "hours" || minimum === "hourRate") {
    if (!canReviewHours(user)) deny(minimum, user.role, "hours");
    if (minimum === "hourRate" && !canSetHourRate(user)) deny(minimum, user.role, "payroll");
  } else if (minimum === "dealProfit") {
    if (!canHandleDealProfit(user)) deny(minimum, user.role, "dealProfit");
  } else if (minimum === "customers") {
    if (!canHandleCustomers(user)) deny(minimum, user.role, "customers");
  } else {
    if (
      (user.payrollOnly && !(options.allowPayrollOnly && minimum === "employee")) ||
      (user.role === "employee" && minimum !== "employee")
    ) {
      deny(minimum, user.role, "employee");
    }
    if (!roleAtLeast(user.role, minimum === "payroll" ? "accountant" : minimum)) {
      deny(minimum, user.role, user.role === "viewer" ? "viewer" : "owner_only");
    }
    if (minimum === "payroll" && !canHandlePayroll(user)) deny(minimum, user.role, "payroll");
  }
  if (user.state === "first_owner" && options.registerFirstOwner !== false) {
    try {
      const methods = signInMethods(appEnv());
      await registerFirstOwner(getPrismaClient(), user.email, {
        actor: user.email,
        ...(canSignOut(methods) && { firstOwner: methods.firstOwner ?? "" }),
      });
    } catch (error) {
      // Someone else became the first user meanwhile, and this email is not one of the users.
      if (error instanceof SettingsError) deny(minimum, null, "unregistered");
      throw error;
    }
  }
  return user.email;
}

/** Guards reads in server components without registering a user. */
export async function requirePageRole(minimum: MinimumRole) {
  try {
    await authorize(minimum, { registerFirstOwner: false });
  } catch (error) {
    if (error instanceof ForbiddenError) redirect(`/forbidden?reason=${error.reason}`);
    if (error instanceof ActorError) redirect("/forbidden?reason=unregistered");
    throw error;
  }
}

/**
 * The first statement of every Server Action (23 §3.1):
 * `const denied = await authorizeAction("accountant"); if (denied) return denied;`. A refusal (or
 * an unknown actor) comes back as `{ ok: false, error }`, never thrown (`lib/action-types.ts`).
 */
export async function authorizeAction(minimum: MinimumRole): Promise<ActionError | null> {
  try {
    await authorize(minimum);
    return null;
  } catch (error) {
    if (error instanceof ActorError) return toActionError(error);
    throw error;
  }
}

/** What a refused download says: one line that leads back to the screens (23 §3.2). */
export function routeDenialMessage(error: ActorError): string {
  if (!(error instanceof ForbiddenError)) return error.message;
  switch (error.reason) {
    case "hours":
    case "dealProfit":
    case "customers":
    case "payroll":
      return error.message;
    case "viewer":
      return "閲覧の役割ではこのファイルを開けません。ブラウザの「戻る」で前の画面に戻ってください";
    case "employee":
      return EMPLOYEE_CANNOT_OPEN_MESSAGE;
    case "owner_only":
      return "このファイルは管理者だけが開けます。ブラウザの「戻る」で前の画面に戻ってください";
    case "unregistered":
      return UNREGISTERED_USER_MESSAGE;
  }
}

/**
 * The first statements of every route handler (23 §3.2):
 * `const denied = await authorizeRoute("accountant"); if (denied) return denied;`. A refusal is a
 * 403 (401 for an unknown actor) with one line of text, or `{ error }` for the JSON APIs.
 */
export async function authorizeRoute(
  minimum: MinimumRole | "signedIn",
  options: { json?: boolean; registerFirstOwner?: boolean; allowPayrollOnly?: boolean } = {},
): Promise<Response | null> {
  try {
    if (minimum === "signedIn") {
      if ((await currentUser()).state === "unregistered") deny("viewer", null, "unregistered");
    } else await authorize(minimum, options);
    return null;
  } catch (error) {
    if (!(error instanceof ActorError)) throw error;
    const status = error instanceof ForbiddenError ? 403 : 401;
    if (minimum === "signedIn") {
      const { ownDenial } = await import("./own/problem");
      return ownDenial(status);
    }
    const message = routeDenialMessage(error);
    const headers = { "cache-control": "no-store" };
    if (options.json) return Response.json({ error: message }, { status, headers });
    return new Response(message, {
      status,
      headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
    });
  }
}

// ---------------------------------------------------------------------------
// Screens (proxy.ts, 23 §3.3)
// ---------------------------------------------------------------------------

/** What 閲覧 may open: the reports tab in 帳簿, book exports, and the refusal page. */
const VIEWER_PATHS = ["/reports", "/settings/export", "/forbidden"] as const;

/** True for `/books?tab=reports`, legacy `/reports`, exports, the refusal page and their pages. */
export function viewerMayOpen(pathname: string, searchParams?: URLSearchParams): boolean {
  if (pathname === "/books") return searchParams?.get("tab") === "reports";
  if (pathname === "/closing/assets" || pathname === "/closing/assets/export") return true;
  if (pathname === "/actions" || pathname === "/api/comments") return true;
  if (pathname === "/closing" && searchParams?.get("tab") === "year-end") return true;
  if (/^\/books\/(transactions|evidence)\/[a-zA-Z0-9_-]{1,64}$/u.test(pathname)) return true;
  if (/^\/api\/documents\/[a-zA-Z0-9_-]{1,64}\/file$/u.test(pathname)) return true;
  return VIEWER_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

/**
 * The one screen whose Server Actions 閲覧 may send: 受け渡しパッケージ「作成を依頼」 (14-reports
 * §16.1). The proxy knows the screen, not the action: `authorizeAction` refuses any other one.
 */
const VIEWER_ACTION_PATH = "/settings/export/package";

/** Why the screen is refused (`/forbidden?reason=…`). */
export type ForbiddenPageReason =
  | "hours"
  | "dealProfit"
  | "customers"
  | "payroll"
  | "employee"
  | "role"
  | "unregistered"
  | "unverified";

export type ProxyDecision =
  | { kind: "next" }
  | {
      kind: "redirect";
      location: "/books?tab=reports" | "/me" | "/me/payslips" | `/sign-in?next=${string}`;
    }
  /** The page `/forbidden?reason=…` with this status. */
  | { kind: "forbidden_page"; reason: ForbiddenPageReason; status: 401 | 403 }
  /** A Server Action or an API request: only the status and one line of text. */
  | { kind: "refuse"; status: 401 | 403; message: string };

export interface ProxyRequest {
  booksOff?: boolean;
  pathname: string;
  /** Query needed for the role-limited 帳簿 view. */
  searchParams?: URLSearchParams;
  /** A Server Action call (`POST` with the `Next-Action` header). */
  serverAction: boolean;
  signInNext?: string;
}

/** `ActorError`'s own message (`lib/actor.ts`). */
const UNVERIFIED_MESSAGE = new ActorError().message;

/** The screens of 給与, and the one that makes the 給与振込 file (its download checks the batch). */
function isPayrollScreen(pathname: string): boolean {
  return (
    pathname === "/payroll" ||
    pathname.startsWith("/payroll/") ||
    pathname === "/payables/transfers" ||
    pathname === "/expenses/payables/transfers"
  );
}

/** A request that only wants a status and a message, not a page. */
function wantsNoPage(request: ProxyRequest): boolean {
  return request.serverAction || request.pathname.startsWith("/api/");
}

/**
 * The proxy's decision (pure, 23 §3.3): `user` is `null` when the actor could not be verified.
 * 未登録 and 閲覧 outside their pages see `/forbidden`; 閲覧's `/` goes to 帳簿; Server Actions and
 * the APIs get a bare 403 (401 unverified). 管理者・経理・最初の管理者 go through.
 */
export function proxyDecision(request: ProxyRequest, user: CurrentUser | null): ProxyDecision {
  if (request.pathname === "/forbidden" || request.pathname.startsWith("/forbidden/")) {
    return { kind: "next" };
  }
  if (user === null) {
    if (request.signInNext !== undefined && !wantsNoPage(request)) {
      return {
        kind: "redirect",
        location: `/sign-in?next=${encodeURIComponent(safeNext(request.signInNext))}`,
      };
    }
    return wantsNoPage(request)
      ? { kind: "refuse", status: 401, message: UNVERIFIED_MESSAGE }
      : { kind: "forbidden_page", reason: "unverified", status: 401 };
  }
  if (user.state === "unregistered") {
    return wantsNoPage(request)
      ? { kind: "refuse", status: 403, message: UNREGISTERED_USER_MESSAGE }
      : { kind: "forbidden_page", reason: "unregistered", status: 403 };
  }
  if (request.pathname.startsWith("/api/own/") || request.pathname.startsWith("/own/"))
    return { kind: "next" };
  if (/^\/customers\/hours(?:\/|$)/.test(request.pathname)) {
    if (canReviewHours(user)) return { kind: "next" };
    return wantsNoPage(request)
      ? { kind: "refuse", status: 403, message: FORBIDDEN_MESSAGES.hours }
      : { kind: "forbidden_page", reason: "hours", status: 403 };
  }
  if (/^\/me\/hours(?:\/|$)/.test(request.pathname) && canWriteHours(user)) return { kind: "next" };
  if (/^\/customers\/(?:orders(?:\/|$)|profit(?:\/|$)|deals\/[^/]+)/.test(request.pathname)) {
    if (canHandleDealProfit(user)) return { kind: "next" };
    return wantsNoPage(request)
      ? { kind: "refuse", status: 403, message: FORBIDDEN_MESSAGES.dealProfit }
      : { kind: "forbidden_page", reason: "dealProfit", status: 403 };
  }
  if (request.pathname === "/customers" || request.pathname.startsWith("/customers/")) {
    if (canHandleCustomers(user)) return { kind: "next" };
    return wantsNoPage(request)
      ? { kind: "refuse", status: 403, message: FORBIDDEN_MESSAGES.customers }
      : { kind: "forbidden_page", reason: "customers", status: 403 };
  }
  if (!user.payrollOnly && /^\/library(?:\/|$)/.test(request.pathname)) return { kind: "next" };
  if (!user.payrollOnly && request.pathname === "/connect/ai") return { kind: "next" };
  if (user.role === "employee") {
    if (!user.payrollOnly && /^\/contracts(?:\/|$)/.test(request.pathname)) return { kind: "next" };
    const ownPage = request.pathname === "/me" || request.pathname.startsWith("/me/");
    if (request.pathname === "/" && !request.serverAction) {
      return { kind: "redirect", location: "/me" };
    }
    const payslips =
      request.pathname === "/me/payslips" || request.pathname.startsWith("/me/payslips/");
    if (
      ownPage &&
      (!user.payrollOnly || ((payslips || request.pathname === "/me") && !request.serverAction))
    )
      return { kind: "next" };
    return wantsNoPage(request)
      ? { kind: "refuse", status: 403, message: EMPLOYEE_CANNOT_OPEN_MESSAGE }
      : { kind: "forbidden_page", reason: "employee", status: 403 };
  }
  if (user.role === "accountant" && !canHandlePayroll(user) && isPayrollScreen(request.pathname)) {
    return wantsNoPage(request)
      ? { kind: "refuse", status: 403, message: FORBIDDEN_MESSAGES.payroll }
      : { kind: "forbidden_page", reason: "payroll", status: 403 };
  }
  if (user.role !== "viewer") return { kind: "next" };
  if (request.serverAction && request.pathname !== VIEWER_ACTION_PATH) {
    return { kind: "refuse", status: 403, message: VIEWER_CANNOT_WRITE_MESSAGE };
  }
  if (request.pathname === "/") return { kind: "redirect", location: "/books?tab=reports" };
  if (
    request.booksOff &&
    (request.pathname === "/export" ||
      (request.pathname === "/books" && request.searchParams?.get("tab") === "evidence"))
  )
    return { kind: "next" };
  if (viewerMayOpen(request.pathname, request.searchParams)) return { kind: "next" };
  return wantsNoPage(request)
    ? { kind: "refuse", status: 403, message: VIEWER_CANNOT_WRITE_MESSAGE }
    : { kind: "forbidden_page", reason: "role", status: 403 };
}

/** Subject IDs come from the authenticated user, never the browser. */
export async function selfServiceIdentity(
  scope: "profile" | "payroll" | "library" | "ai" = "profile",
) {
  const cached = await currentUser();
  // The first write can have registered the owner earlier in this request.
  const user = cached.state === "first_owner" ? await readCurrentUser() : cached;
  if (
    user.state !== "registered" ||
    !user.id ||
    (user.role === "viewer" && scope !== "library" && scope !== "ai")
  ) {
    throw new ForbiddenError("unregistered");
  }
  if (user.payrollOnly && scope !== "payroll") throw new ForbiddenError("employee");
  return { ...user, id: user.id };
}

/** The caller must query using the returned employee ID. A payroll path may never select another. */
export async function selfServiceEmployeeId(requestedId?: string): Promise<string> {
  const user = await selfServiceIdentity("payroll");
  if (!user.employeeId || (requestedId !== undefined && user.employeeId !== requestedId)) {
    throw new ForbiddenError("employee");
  }
  return user.employeeId;
}
