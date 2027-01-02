import type { NavItem } from "@/components/app-shell/nav-paths";
const SALES: NavItem = {
  key: "invoices",
  label: "売上・請求",
  href: "/sales",
  match: ["/invoices", "/receivables"],
  railSeparator: true,
  feature: "invoicing",
};
export const invoicingNav = {
  main: [SALES],
  more: {
    key: "sales",
    feature: "invoicing",
    label: "売上・請求",
    items: [
      { label: "請求書・見積書", href: "/sales?queue=all", summary: "書類の作成と送付" },
      { label: "入金待ち", href: "/sales?queue=receivable", summary: "請求の入金状況" },
    ],
  },
} as const;
