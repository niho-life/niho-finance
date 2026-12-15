import { CORPORATE_SEGMENT_CODE, type CalendarDate } from "@niho-finance/ledger";
import type { CashflowContractPayment } from "@niho-finance/reports";
import type { Db } from "./audit";
import { fromDbDate, toDbDate } from "./dates";

export async function loadCashflowContractPayments(
  db: Db,
  start: CalendarDate,
  end: CalendarDate,
): Promise<CashflowContractPayment[]> {
  const partnerFields = {
    id: true,
    isIndividual: true,
    defaultAccountId: true,
    defaultSegmentId: true,
  } as const;
  const installments = await db.contractInstallment.findMany({
    where: {
      plannedOn: { lte: toDbDate(end) },
      OR: [{ dueOn: { gt: toDbDate(start) } }, { receivedOn: null, payableDocumentId: null }],
      contract: { cancelledAt: null },
    },
    orderBy: [{ dueOn: "asc" }, { id: "asc" }],
    select: {
      id: true,
      plannedOn: true,
      dueOn: true,
      plannedAmount: true,
      payableDocumentId: true,
      receivedOn: true,
      payableDocument: { select: { payableEntry: { select: { status: true } } } },
      contract: {
        select: {
          id: true,
          work: true,
          endsOn: true,
          terminationOn: true,
          partner: { select: { ...partnerFields, mergedInto: { select: partnerFields } } },
        },
      },
    },
  });
  if (!installments.length) return [];
  const [accounts, corporate] = await Promise.all([
    db.account.findMany({
      where: { kind: { in: ["expense", "asset"] } },
      select: { id: true, code: true, kind: true, defaultSegmentId: true },
    }),
    db.segment.findUnique({ where: { code: CORPORATE_SEGMENT_CODE }, select: { id: true } }),
  ]);
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const byCode = new Map(accounts.map((account) => [account.code, account]));
  return installments.flatMap((row) => {
    const { contract } = row;
    const posted = row.payableDocument?.payableEntry?.status === "posted";
    if ((row.payableDocumentId || row.receivedOn) && !posted) return [];
    const effectiveEnd = contract.terminationOn ?? contract.endsOn;
    if (!posted && row.plannedOn > effectiveEnd) return [];
    const partner = contract.partner.mergedInto ?? contract.partner;
    const account =
      (partner.defaultAccountId ? byId.get(partner.defaultAccountId) : undefined) ??
      byCode.get(partner.isIndividual ? "5110" : "5100");
    return [
      {
        id: row.id,
        contractId: contract.id,
        label: `業務委託 · ${contract.work}`,
        partnerId: partner.id,
        accountId: account?.id ?? null,
        isAsset: account?.kind === "asset",
        segmentId: partner.defaultSegmentId ?? account?.defaultSegmentId ?? corporate?.id ?? null,
        plannedOn: fromDbDate(row.plannedOn),
        dueOn: fromDbDate(row.dueOn),
        amount: row.plannedAmount,
        posted,
      },
    ];
  });
}
