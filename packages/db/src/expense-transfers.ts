import { loadExpenseOverview } from "./expenses";

import type { TransferSource } from "./transfer-types";
import { employeeTransferAccount, employeeSettingsHref } from "./transfer-batches";
export const expenseTransfers: TransferSource = {
  order: 3,
  async load({ db, kind, today, has }) {
    if (kind !== "general") return;
    const expense = await loadExpenseOverview(db, { paymentsLimit: 1 });
    return async () => {
      const claimRows = (
        await Promise.all(
          expense.unpaid.groups.map(async (group) => {
            const claims = group.claims.filter((row) => has(`claim:${row.id}`));
            if (!claims.length) return [];
            const claimant = await db.user.findUnique({
              where: { id: group.claimant.id },
              select: { employeeId: true },
            });
            const recipient = await employeeTransferAccount(db, claimant?.employeeId ?? null);
            return claims.map((row) => ({
              ref: `claim:${row.id}`,
              claimantId: group.claimant.id,
              label: group.claimant.displayName,
              dueOn: row.spentOn > today ? row.spentOn : today,
              amount: row.amount,
              recipient,
              problem: null,
              settingsHref: claimant?.employeeId
                ? employeeSettingsHref(claimant.employeeId)
                : "/settings/users",
            }));
          }),
        )
      ).flat();
      return claimRows;
    };
  },
};
