import { payableFeePreview } from "./payable-withholding";
import { listPayables } from "./payables";

import type { TransferSource } from "./transfer-types";
import { partnerAccount } from "./transfer-batches";
export const payableTransfers: TransferSource = {
  order: 1,
  async load({ db, kind, today, has }) {
    if (kind !== "general") return;
    const payables = await listPayables(db, { view: "due", status: "open" }, 1, {
      today,
      pageSize: 100_000,
    });
    return async () => {
      const payableRows = await Promise.all(
        payables.rows
          .filter((row) => has(`payable:${row.documentId}`))
          .map(async (row) => {
            const dueOn = row.dueDate ?? row.invoiceDate;
            const fee = await payableFeePreview(
              db,
              row.registration.id,
              row.amount,
              row.remaining,
              dueOn,
            );
            return {
              ref: `payable:${row.documentId}`,
              label: row.partnerName,
              title: row.title,
              registrationId: row.registration.id,
              gross: row.remaining,
              dueOn,
              amount: fee?.net ?? row.remaining,
              withholding: fee?.withheld ?? 0n,
              recipient: await partnerAccount(db, row.partnerId),
              problem: fee?.kind === "unknown" ? "源泉徴収を確かめる" : null,
              settingsHref:
                fee?.kind === "unknown"
                  ? `/payables/${row.documentId}#fee-withholding`
                  : `/settings/partners/${row.partnerId ?? ""}#partner-payment`,
            };
          }),
      );
      return payableRows;
    };
  },
};
