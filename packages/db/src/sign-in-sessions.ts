import { createHash, randomBytes } from "node:crypto";
import { Prisma, type PrismaClient } from "./prisma";
import { newId } from "./ids";

type Identity =
  { method: "oidc"; email: string } | { method: "handoff"; email: string; jti: string };

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export async function createSignInSession(db: PrismaClient, identity: Identity, now = new Date()) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + 7 * 86400_000);
  const ticketSha256 = identity.method === "handoff" ? digest(identity.jti) : null;
  try {
    await db.$transaction([
      db.signInSession.deleteMany({ where: { expiresAt: { lte: now } } }),
      db.signInSession.create({
        data: {
          id: newId(),
          tokenSha256: digest(token),
          email: identity.email,
          method: identity.method,
          ticketSha256,
          createdAt: now,
          expiresAt,
        },
        select: { id: true },
      }),
    ]);
    return { token, expiresAt };
  } catch (error) {
    if (
      ticketSha256 &&
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return null;
    }
    throw error;
  }
}

export async function signInEmail(db: PrismaClient, token: string, now = new Date()) {
  const row = await db.signInSession.findUnique({
    where: { tokenSha256: digest(token), endedAt: null, expiresAt: { gt: now } },
    select: { email: true },
  });
  return row?.email;
}

export async function endSignInSession(db: PrismaClient, token: string, now = new Date()) {
  await db.signInSession.updateMany({
    where: { tokenSha256: digest(token), endedAt: null },
    data: { endedAt: now },
  });
}
