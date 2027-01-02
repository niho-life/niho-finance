import type { Db } from "./audit";
export type WithdrawalPayment = { no: number; partner: string; amount: string };

export async function outgoingAllocations(db: Db, statementIds: string[]) {
  return db.depositAllocation.findMany({
    where: {
      statementId: { in: statementIds },
      cancelledAt: null,
      statement: { amount: { lt: 0n } },
    },
    orderBy: { journalEntryId: "asc" },
    select: {
      statementId: true,
      journalEntryId: true,
      amount: true,
      journal: {
        select: {
          no: true,
          manualTradeSettlement: {
            select: {
              id: true,
              tradeId: true,
              trade: { select: { partner: { select: { name: true } } } },
            },
          },
          documentLinks: { select: { documentId: true } },
          lines: {
            where: { partnerId: { not: null } },
            select: { partner: { select: { name: true } } },
            take: 1,
          },
        },
      },
    },
  });
}

export type OutgoingAllocation = Awaited<ReturnType<typeof outgoingAllocations>>[number];
