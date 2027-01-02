import { customerBilling, dealBilling } from "@/app/customers/profit/billing";
import { DealList } from "@/app/customers/profit/list";
import { DealPanel } from "@/app/customers/profit/panel";
import { orderInput, canHandleDealProfit, loadDocumentDeal, saveWithDeal } from "@niho-finance/db";
import type { Feature } from "./types";

export const dealProfit: Feature = {
  customerBilling,
  dealBilling,
  customerTab: {
    key: "orders",
    label: "受注",
    feature: "dealProfit",
    href: "/customers/orders",
    visible: (enabled, user) => enabled && canHandleDealProfit(user),
  },
  routes: [
    "customers/orders",
    "customers/orders/[id]",
    "customers/orders/[id]/edit",
    "customers/deals/[id]/orders/new",
    "customers/profit",
    "customers/profit/unassigned",
    "customers/deals/[id]",
  ],
  dealProfit: {
    orderInput,
    loadDocumentDeal,
    saveWithDeal,
    DealPanel,
    visible: (enabled, user) => enabled && canHandleDealProfit(user),
    prefix: "/customers/deals/",
    DealList,
  },
};
