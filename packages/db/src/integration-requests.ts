/**
 * 二重登録の防止 (27-platform §5.3). One row per 連携先 and Idempotency-Key, inserted before the
 * write it stands for and in the same transaction: when the write fails, the row is gone with it.
 */
import type { Db } from "./audit";
import { newId } from "./ids";
import { Prisma, type IntegrationRequest } from "./prisma";
import type { Tx } from "./transaction";

/** How long the answer itself is kept. The row stays. */
const RESPONSE_DAYS = 30;

export interface IntegrationRequestClaim {
  integrationId: string;
  idempotencyKey: string;
  operation: string;
  /** Of the operation and its whole input, what the path names included (packages/api, run.ts). */
  requestSha256: string;
}

/**
 * Takes the key for this transaction and returns the row's ID, or returns the request that already
 * had it. While another transaction holds the same key this waits until that one ends.
 */
export async function claimIntegrationRequest(
  tx: Tx,
  claim: IntegrationRequestClaim,
): Promise<{ claimed: string } | { earlier: IntegrationRequest }> {
  const id = newId();
  // INSERT … ON CONFLICT DO NOTHING
  const { count } = await tx.integrationRequest.createMany({
    data: [{ id, ...claim }],
    skipDuplicates: true,
  });
  if (count === 1) return { claimed: id };
  const { integrationId, idempotencyKey } = claim;
  return {
    earlier: await tx.integrationRequest.findUniqueOrThrow({
      where: { integrationId_idempotencyKey: { integrationId, idempotencyKey } },
    }),
  };
}

export async function answerIntegrationRequest(
  tx: Tx,
  id: string,
  answer: { entity: string; entityId: string; status: number; response: Prisma.InputJsonValue },
): Promise<void> {
  await tx.integrationRequest.update({ where: { id }, data: answer });
}

/** The daily job: erases the answers older than 30 days and returns how many. */
export async function eraseIntegrationResponses(db: Db, now: Date): Promise<number> {
  const { count } = await db.integrationRequest.updateMany({
    where: {
      response: { not: Prisma.DbNull },
      createdAt: { lt: new Date(now.getTime() - RESPONSE_DAYS * 86_400_000) },
    },
    data: { response: Prisma.DbNull },
  });
  return count;
}
