import { createSignInSession, getPrismaClient, signInEmail } from "@niho-finance/db";
import { z } from "zod";
import { NextResponse } from "next/server";
import type { SessionConfig } from "./config";
import { safeNext } from "./next";

export function signInEmailClaim(value: unknown) {
  return z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u)
    .parse(value);
}

export function sessionCookie(config: SessionConfig, name = "niho_session") {
  return {
    name: config.secure ? "__Host-" + name : name,
    secure: config.secure,
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
  };
}

export async function sessionActor(headers: Headers, config: SessionConfig) {
  const name = sessionCookie(config).name;
  const cookie = headers
    .get("cookie")
    ?.split(";")
    .find((part) => part.trimStart().startsWith(name + "="));
  const token = cookie?.slice(cookie.indexOf("=") + 1);
  if (!token || !/^[A-Za-z0-9_-]{43}$/u.test(token)) return;
  return signInEmail(getPrismaClient(), token);
}

export function failure(config: SessionConfig, reason: "expired" | "reused" | "invalid") {
  return NextResponse.redirect(new URL("/sign-in?reason=" + reason, config.origin), 303);
}

export async function signIn(
  config: SessionConfig,
  identity: Parameters<typeof createSignInSession>[1],
  next: unknown,
) {
  const session = await createSignInSession(getPrismaClient(), identity);
  if (!session) return failure(config, "reused");
  const response = NextResponse.redirect(new URL(safeNext(next), config.origin), 303);
  response.cookies.set({
    ...sessionCookie(config),
    value: session.token,
    expires: session.expiresAt,
  });
  return response;
}
