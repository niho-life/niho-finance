import { DealList } from "@/app/customers/profit/list";
import { DealPanel } from "@/app/customers/profit/panel";
import { canHandleDealProfit, loadDocumentDeal, saveWithDeal } from "@niho-finance/db";
import type { Feature } from "./types";

export const dealProfit: Feature = {
  routes: ["customers/profit", "customers/profit/unassigned", "customers/deals/[id]"],
  dealProfit: {
    loadDocumentDeal,
    saveWithDeal,
    DealPanel,
    visible: (enabled, user) => enabled && canHandleDealProfit(user),
    prefix: "/customers/deals/",
    DealList,
  },
};
