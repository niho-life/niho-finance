import { fromDbDate } from "./dates";
import { tradeOrigin } from "./trade-origin";
import { listManualOpenTrades } from "./manual-trades";

import type { TransferSource } from "./transfer-types";
import { partnerAccount } from "./transfer-batches";
export const manualTransfers: TransferSource = {
  order: 2,
  async load({ db, kind, has }) {
    if (kind !== "general") return;
    const manual = await listManualOpenTrades(db, "payable", { limit: 100_000 });
    return async () => {
      const manualRows = await Promise.all(
        manual
          .filter((row) => has(`manual:${row.id}`))
          .map(async (row) => ({
            ref: `manual:${row.id}`,
            label: row.partner.name,
            title: tradeOrigin(row).title,
            dueOn: fromDbDate(row.dueDate),
            amount: row.balance,
            recipient: await partnerAccount(db, row.partnerId),
            problem: null,
            settingsHref: `/settings/partners/${row.partnerId}#partner-payment`,
          })),
      );
      return manualRows;
    };
  },
};
