import { createHash, randomBytes } from "node:crypto";
import type { Db } from "./audit";
import { runInTransaction } from "./transaction";
import { newId } from "./ids";

type Identity =
  { method: "oidc"; email: string } | { method: "handoff"; email: string; jti: string };

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export async function createSignInSession(db: Db, identity: Identity, now = new Date()) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + 7 * 86400_000);
  const ticketSha256 = identity.method === "handoff" ? digest(identity.jti) : null;
  return runInTransaction(db, async (tx) => {
    await tx.signInSession.deleteMany({ where: { expiresAt: { lte: now } } });
    const { count } = await tx.signInSession.createMany({
      data: {
        id: newId(),
        tokenSha256: digest(token),
        email: identity.email,
        method: identity.method,
        ticketSha256,
        createdAt: now,
        expiresAt,
      },
      skipDuplicates: true,
    });
    return count === 1 ? { token, expiresAt } : null;
  });
}

export async function signInEmail(db: Db, token: string, now = new Date()) {
  const row = await db.signInSession.findUnique({
    where: { tokenSha256: digest(token), endedAt: null, expiresAt: { gt: now } },
    select: { email: true },
  });
  return row?.email;
}

export async function endSignInSession(db: Db, token: string, now = new Date()) {
  await db.signInSession.updateMany({
    where: { tokenSha256: digest(token), endedAt: null },
    data: { endedAt: now },
  });
}
