import { randomUUID } from "node:crypto";
import { EVIDENCE_MAIL_MIME, READABLE_MIMES } from "@niho-finance/reader";
import { Prisma } from "./prisma";
import type { Db } from "./audit";
import { runInTransaction } from "./transaction";

const LEASE_MS = 5 * 60_000;
export const AUTO_READING_BUDGET_ERROR = "自動読み取りの月間予算に達しました";
const readableDocument: Prisma.DocumentWhereInput = {
  OR: [
    { mime: { in: [...READABLE_MIMES] } },
    {
      mime: EVIDENCE_MAIL_MIME,
      emailReception: {
        is: {
          OR: [{ readAsMessage: true }, { attachments: { none: {} } }],
        },
      },
    },
  ],
};
const active = (now: Date): Prisma.DateTimeNullableFilter => ({ gt: now });

export async function queueDocumentReading(db: Db, id: string, now = new Date()): Promise<boolean> {
  const result = await db.document.updateMany({
    where: {
      id,
      status: { not: "voided" },
      AND: [readableDocument],
      extraction: { equals: Prisma.AnyNull },
      autoReadQueuedAt: null,
      autoReadError: null,
    },
    data: { autoReadQueuedAt: now },
  });
  return result.count === 1;
}

export interface AutoReadingBudget {
  from: Date;
  to: Date;
  limit: bigint;
  reservation: bigint;
}

/** Claims a document outside provider I/O. Manual reads and background deliveries share the lease. */
export function claimDocumentReading(
  db: Db,
  id: string,
  budget?: AutoReadingBudget,
  now = new Date(),
) {
  return runInTransaction(db, async (tx) => {
    const leaseId = randomUUID();
    if (budget) {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('reader-monthly-budget'))::text AS "locked"`;
    }
    const result = await tx.document.updateMany({
      where: {
        id,
        status: { not: "voided" },
        AND: [readableDocument],
        OR: [{ readLeaseUntil: null }, { readLeaseUntil: { lte: now } }],
        ...(budget
          ? { autoReadQueuedAt: { not: null }, extraction: { equals: Prisma.AnyNull } }
          : {}),
      },
      data: {
        readLeaseId: leaseId,
        readLeaseUntil: new Date(now.getTime() + LEASE_MS),
        autoReadReservation: budget?.reservation ?? null,
      },
    });
    if (!result.count) return null;
    if (budget) {
      const used = await tx.externalApiUsage.aggregate({
        where: { service: "reader", at: { gte: budget.from, lt: budget.to } },
        _sum: { costNanoUsd: true },
      });
      const reserved = await tx.document.aggregate({
        where: { readLeaseUntil: active(now) },
        _sum: { autoReadReservation: true },
      });
      if (
        (used._sum.costNanoUsd ?? 0n) + (reserved._sum.autoReadReservation ?? 0n) >
        budget.limit
      ) {
        await finishDocumentReading(tx, id, leaseId, AUTO_READING_BUDGET_ERROR);
        return null;
      }
    }
    return leaseId;
  });
}

export async function finishDocumentReading(
  db: Db,
  id: string,
  leaseId: string,
  autoError: string | null,
) {
  await db.document.updateMany({
    where: { id, readLeaseId: leaseId },
    data: {
      readLeaseId: null,
      readLeaseUntil: null,
      autoReadReservation: null,
      autoReadQueuedAt: null,
      autoReadError: autoError,
    },
  });
}

export async function failQueuedDocumentReading(db: Db, id: string, reason: string) {
  await db.document.updateMany({
    where: { id, autoReadQueuedAt: { not: null }, readLeaseId: null },
    data: { autoReadQueuedAt: null, autoReadError: reason },
  });
}
