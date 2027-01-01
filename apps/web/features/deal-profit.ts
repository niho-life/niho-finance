import { canHandleDealProfit } from "@niho-finance/db";
import type { Feature } from "./types";

export const dealProfit: Feature = {
  routes: ["customers/profit", "customers/deals/[id]"],
  dealProfit: {
    visible: (enabled, user) => enabled && canHandleDealProfit(user),
    prefix: "/customers/deals/",
    tab: "/customers/profit",
  },
};
