import { DealPanel } from "@/app/customers/profit/panel";
import { canHandleDealProfit, loadDocumentDeal, saveWithDeal } from "@niho-finance/db";
import type { Feature } from "./types";

export const dealProfit: Feature = {
  routes: ["customers/profit", "customers/profit/unassigned", "customers/deals/[id]"],
  customerTab: {
    key: "profit",
    feature: "dealProfit",
    label: "粗利",
    href: "/customers/profit",
    visible: (enabled, user) => enabled && canHandleDealProfit(user),
  },
  dealProfit: {
    loadDocumentDeal,
    saveWithDeal,
    DealPanel,
    visible: (enabled, user) => enabled && canHandleDealProfit(user),
    prefix: "/customers/deals/",
    tab: "/customers/profit",
  },
};
