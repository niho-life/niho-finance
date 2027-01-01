import type { NavItem } from "@/components/app-shell/nav-paths";
export const BOOKS: NavItem = {
  key: "reports",
  label: "帳簿",
  href: "/books",
  match: ["/entries", "/reports", "/imports"],
  railSeparator: true,
};
const CLOSING: NavItem = {
  key: "closing",
  label: "月次・決算",
  href: "/closing",
  match: ["/calendar"],
  railSeparator: true,
};

export const EVIDENCE_NAV: NavItem = {
  key: "documents",
  label: "証憑",
  href: "/books?tab=evidence",
  match: ["/documents"],
  railSeparator: true,
};

export const CLOSING_TABS = [
  { key: "review", label: "月次確認", href: "/closing?tab=review", summary: "締める前の確認" },
  { key: "deadlines", label: "期限", href: "/closing?tab=deadlines", summary: "申告・届出・納付" },
  { key: "year-end", label: "決算", href: "/closing?tab=year-end", summary: "決算整理と締め" },
  { key: "filing", label: "申告", href: "/closing?tab=filing", summary: "検算と転記" },
] as const;

export const booksNav = {
  main: [BOOKS, CLOSING],
  evidence: EVIDENCE_NAV,
  closingTabs: CLOSING_TABS,
  more: { key: "closing", label: "月次・決算", items: CLOSING_TABS },
  viewer: [
    { ...BOOKS, href: "/books?tab=reports" },
    { key: "closing", label: "固定資産台帳", href: "/closing/assets" },
  ],
  tab: BOOKS,
} as const;
