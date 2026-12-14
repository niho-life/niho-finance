import Link from "next/link";

type Section = "actions" | "books" | "sales" | "expenses" | "closing";
type SectionTab = { key: string; label: string; href: string };

const TABS: Record<Section, { label: string; items: readonly SectionTab[] }> = {
  actions: {
    label: "要対応の種類",
    items: [
      { key: "statements", label: "明細", href: "/actions?tab=record" },
      {
        key: "documents",
        label: "証憑",
        href: "/actions?tab=record&source=documents",
      },
      { key: "waiting", label: "待機中", href: "/actions?tab=waiting" },
    ],
  },
  books: {
    label: "帳簿の種類",
    items: [
      { key: "transactions", label: "取引", href: "/books?tab=transactions" },
      { key: "statements", label: "明細", href: "/books?tab=statements" },
      { key: "evidence", label: "証憑", href: "/books?tab=evidence" },
      { key: "reports", label: "報告", href: "/books?tab=reports" },
    ],
  },
  sales: {
    label: "売上・請求の種類",
    items: [
      { key: "invoices", label: "請求書・見積書", href: "/sales?tab=invoices" },
      { key: "receivables", label: "入金待ち", href: "/sales?tab=receivables" },
    ],
  },
  expenses: {
    label: "経費・支払の種類",
    items: [
      { key: "payables", label: "支払予定", href: "/expenses?tab=payables" },
      { key: "claims", label: "立替精算", href: "/expenses?tab=claims" },
    ],
  },
  closing: {
    label: "月次・決算の種類",
    items: [
      { key: "monthly", label: "月次・決算", href: "/closing?tab=monthly" },
      { key: "deadlines", label: "期限", href: "/closing?tab=deadlines" },
    ],
  },
};

/** Switch between existing screens that share one task-oriented navigation area. */
export function SectionTabs({ section, current }: { section: Section; current: string }) {
  const group = TABS[section];
  return (
    <nav
      aria-label={group.label}
      className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 md:mx-0 md:px-0"
    >
      {group.items.map((item) => {
        const active = item.key === current;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={`flex min-h-10 shrink-0 items-center rounded-full border px-4 text-sm font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
              active
                ? "border-text bg-track text-text"
                : "border-border text-muted hover:border-border-2 hover:text-text"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
