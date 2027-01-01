import type { Db } from "./audit";
import type { CalendarDate } from "@niho-finance/ledger";
import { getPayableDetail, listPayables } from "./payables";

export const payableNotices = {
  async list(db: Db, today: CalendarDate) {
    const documents = await listPayables(db, { status: "open", view: "due" }, 1, {
      today,
      pageSize: 500,
    });
    return documents.rows.flatMap((row) =>
      row.partnerId
        ? [
            {
              kind: "document" as const,
              id: row.documentId,
              partnerId: row.partnerId,
              partnerName: row.partnerName,
              title: row.title,
              due: row.dueDate,
              amount: row.remaining,
            },
          ]
        : [],
    );
  },
  async values(db: Db, id: string, today: CalendarDate) {
    const payable = await getPayableDetail(db, id, { today });
    if (
      payable?.partnerId &&
      (payable.state === "unpaid" || payable.state === "partial") &&
      payable.remaining > 0n
    ) {
      return {
        partnerId: payable.partnerId,
        title: payable.title,
        due: payable.dueDate,
        gross: payable.remaining,
        withheld: payable.withholding?.withheld ?? 0n,
      };
    }
    return null;
  },
};
