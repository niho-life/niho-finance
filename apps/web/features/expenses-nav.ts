import type { NavItem, NavFeatures, MoreGroup } from "@/components/app-shell/nav-paths";
const EXPENSES: NavItem = {
  key: "expenses",
  label: "経費・支払",
  href: "/expenses",
  match: ["/payables"],
};
export const expensesNav = {
  resolve<T extends NavItem | MoreGroup>(item: T, features: NavFeatures): readonly T[] {
    return features.books === false &&
      !features.payables &&
      !features.expenseRequests &&
      !features.openPayments
      ? []
      : [item];
  },
  main: [EXPENSES],
  more: {
    key: "expenses",
    label: "経費・支払",
    items: [{ label: "経費・支払", href: "/expenses", summary: "経費の記録と支払" }],
  },
} as const;
