import { postedYearEndDelta } from "./year-end-self-service";
import { type ZenginTransferKind } from "@niho-finance/importers";
import { type Db } from "./audit";
import { getPayrollRun } from "./payroll";
import { getBonusRun } from "./payroll-yearend";

import type { TransferCandidate, TransferSource } from "./transfer-types";
import { employeeTransferAccount, employeeSettingsHref } from "./transfer-batches";
export const payrollTransfers: TransferSource = {
  order: 0,
  async load({ db, kind, runId, has }) {
    if (kind === "general") return;
    const rows = await payrollRows(db, kind, runId, has);
    return () => rows;
  },
};
async function payrollRows(
  db: Db,
  kind: Exclude<ZenginTransferKind, "general">,
  runId: string | null | undefined,
  has: (ref: string) => boolean,
): Promise<TransferCandidate[]> {
  const run = runId
    ? await (kind === "bonus" ? getBonusRun(db, runId) : getPayrollRun(db, runId))
    : null;
  if (!run) return [];
  const rows = await Promise.all(
    run.items.map(async (row) => {
      const delta = await postedYearEndDelta(
        db,
        kind === "bonus" ? "bonus" : "monthly",
        run.id,
        row.employeeId,
      );
      return { row, amount: row.result.netPay - delta };
    }),
  );
  const baseKind = kind === "bonus" ? "bonus" : "monthly";
  const payouts = await db.payrollPayout.findMany({
    where: { sourceKind: baseKind, sourceId: run.id, voidedAt: null },
    select: { employeeIds: true, yearEndRefundEmployeeIds: true },
  });
  const paidEmployees = new Set(
    payouts.flatMap(({ employeeIds }) =>
      Array.isArray(employeeIds)
        ? employeeIds.filter((id): id is string => typeof id === "string")
        : [],
    ),
  );
  const includedRefundEmployees = new Set(
    payouts.flatMap(({ yearEndRefundEmployeeIds }) =>
      Array.isArray(yearEndRefundEmployeeIds)
        ? yearEndRefundEmployeeIds.filter((id): id is string => typeof id === "string")
        : [],
    ),
  );
  const candidates = await Promise.all(
    rows
      .filter(
        ({ row, amount }) =>
          amount > 0n &&
          !paidEmployees.has(row.employeeId) &&
          has(`${kind}:${run.id}:${row.employeeId}`),
      )
      .map(async ({ row, amount }) => ({
        ref: `${kind}:${run.id}:${row.employeeId}`,
        label: row.name,
        dueOn: run.paymentDate,
        amount,
        recipient: await employeeTransferAccount(db, row.employeeId),
        problem: null,
        settingsHref: employeeSettingsHref(row.employeeId),
      })),
  );
  const yearEnds = await db.payrollYearEnd.findMany({
    where: {
      employee: { payrollReady: true },
      ...(kind === "bonus"
        ? { settledBonusRunId: run.id }
        : { settledRunId: run.id, settledBonusRunId: null }),
      difference: { lt: 0n },
      settlementEntry: { status: "posted" },
    },
    include: { employee: { select: { name: true } } },
  });
  for (const yearEnd of yearEnds) {
    const paid = paidEmployees.has(yearEnd.employeeId);
    const ref = `${kind}:${run.id}:${yearEnd.employeeId}:year-end:${yearEnd.id}`;
    if (paid && !includedRefundEmployees.has(yearEnd.employeeId) && has(ref))
      candidates.push({
        ref,
        label: `${yearEnd.employee.name} · 年末調整還付`,
        dueOn: run.paymentDate,
        amount: -yearEnd.difference,
        recipient: await employeeTransferAccount(db, yearEnd.employeeId),
        problem: null,
        settingsHref: employeeSettingsHref(yearEnd.employeeId),
      });
  }
  return candidates;
}
