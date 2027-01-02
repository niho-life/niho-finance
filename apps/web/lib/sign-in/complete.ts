import {
  createSignInSession,
  endSignInSession,
  getPrismaClient,
  lockSettings,
  resolveUserAccess,
  runInTransaction,
} from "@niho-finance/db";
import { NextResponse } from "next/server";
import { toCurrentUser } from "../authz";
import type { SessionConfig } from "./config";
import { safeNext } from "./next";
import { failure, sessionCookie, sessionToken } from "./session";

export async function signIn(
  headers: Headers,
  config: SessionConfig,
  identity: Parameters<typeof createSignInSession>[1],
  next: unknown,
) {
  const previous = sessionToken(headers, config);
  // Serialize the access check and issuance with setUserActive.
  const session = await runInTransaction(getPrismaClient(), async (tx) => {
    await lockSettings(tx, "users");
    const access = await resolveUserAccess(tx, identity.email);
    if (toCurrentUser(identity.email, access).state !== "unregistered") {
      return createSignInSession(tx, identity);
    }
    if (previous) await endSignInSession(tx, previous);
    return "unregistered" as const;
  });
  if (session === "unregistered") {
    const response = NextResponse.redirect(
      new URL("/forbidden?reason=unregistered", config.origin),
      303,
    );
    // A POST from the company's own site does not carry our Lax cookie, so it may be there unseen.
    response.cookies.set({ ...sessionCookie(config), value: "", maxAge: 0 });
    return response;
  }
  if (!session) return failure(config, "reused");
  const response = NextResponse.redirect(new URL(safeNext(next), config.origin), 303);
  response.cookies.set({
    ...sessionCookie(config),
    value: session.token,
    expires: session.expiresAt,
  });
  return response;
}
