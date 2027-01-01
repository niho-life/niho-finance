// Requires features: deal-profit
import { restoreProfitLinks } from "../deal-links";
import { canHandleDealProfit } from "../users";
import type { Feature } from "./types";

export const dealProfit: Feature = {
  keys: ["dealProfit"],
  onDealRestore: restoreProfitLinks,
  async openWork(db) {
    const count = await db.deal.count({
      where: {
        deletedAt: null,
        customer: { deletedAt: null },
        AND: [
          { OR: [{ stage: { kind: "won" } }, { dealOrders: { some: { deletedAt: null } } }] },
          {
            OR: [
              { dealPlan: null },
              { dealPlan: { deletedAt: { not: null } } },
              { dealPlan: { completedOn: null } },
            ],
          },
        ],
      },
    });
    return { dealProfit: count };
  },
  async backupDenial(db, user) {
    if (canHandleDealProfit(user)) return null;
    const company = await db.company.findFirst({
      select: { dealProfitEnabled: true, customersEnabled: true },
      orderBy: { createdAt: "asc" },
    });
    if (
      (company?.customersEnabled && company.dealProfitEnabled) ||
      (await db.dealOrder.count()) ||
      (await db.dealLink.count()) ||
      (await db.dealItem.count()) ||
      (await db.dealPlan.count())
    )
      return "全データの控えには案件の収支を扱う権限が必要です";
    return null;
  },
};
