import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createUser,
  setUserActive,
  createSignInSession,
  endSignInSession,
  exportBackupSnapshot,
  signInEmail,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("sign-in sessions", () => {
  const email = "owner@example.com";

  it("consumes the same jti once, including after sign-out", async () => {
    const db = testPrisma();
    const identity = { method: "handoff", email, jti: randomUUID() } as const;
    const results = await Promise.all([
      createSignInSession(db, identity),
      createSignInSession(db, identity),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const session = results[0] ?? results[1]!;
    expect(await signInEmail(db, session.token)).toBe(email);
    const row = await db.signInSession.findFirstOrThrow({
      where: { email, expiresAt: session.expiresAt },
    });
    expect(row.ticketSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(row.tokenSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(row)).not.toContain(session.token);
    expect(JSON.stringify(row)).not.toContain(identity.jti);
    expect((await exportBackupSnapshot(db)).tables.sign_in_session).toEqual([]);
    await endSignInSession(db, session.token);
    expect(await signInEmail(db, session.token)).toBeUndefined();
    expect(await createSignInSession(db, identity)).toBeNull();
    expect(
      (await db.signInSession.findUniqueOrThrow({ where: { id: row.id } })).endedAt,
    ).toBeInstanceOf(Date);
  });

  it("ends every session of the disabled user and keeps them ended after reactivation", async () => {
    const db = testPrisma();
    const target = randomUUID() + "@example.com";
    const user = await createUser(db, { email: target, role: "viewer" }, { actor: email });
    const oidc = (await createSignInSession(db, { method: "oidc", email: target }))!;
    const ticket = { method: "handoff", email: target, jti: randomUUID() } as const;
    const handoff = (await createSignInSession(db, ticket))!;
    const other = (await createSignInSession(db, { method: "oidc", email }))!;
    await setUserActive(db, { id: user.id, isActive: false }, { actor: email });
    expect(await db.signInSession.count({ where: { email: target, endedAt: { not: null } } })).toBe(
      2,
    );
    expect(await signInEmail(db, other.token)).toBe(email);
    await setUserActive(db, { id: user.id, isActive: true }, { actor: email });
    expect(await signInEmail(db, oidc.token)).toBeUndefined();
    expect(await signInEmail(db, handoff.token)).toBeUndefined();
    expect(await createSignInSession(db, ticket)).toBeNull();
  });

  it("expires at seven days and removes the row on the next login", async () => {
    const db = testPrisma();
    const identity = { method: "oidc", email } as const;
    const now = new Date();
    const session = (await createSignInSession(db, identity, now))!;
    expect(session.expiresAt.getTime() - now.getTime()).toBe(7 * 86400_000);
    expect(await signInEmail(db, session.token, new Date(session.expiresAt.getTime() - 1))).toBe(
      email,
    );
    expect(await signInEmail(db, session.token, session.expiresAt)).toBeUndefined();
    const row = await db.signInSession.findFirstOrThrow({
      where: { email, expiresAt: session.expiresAt },
    });
    await createSignInSession(db, identity, session.expiresAt);
    expect(await db.signInSession.findUnique({ where: { id: row.id } })).toBeNull();
  });
});
