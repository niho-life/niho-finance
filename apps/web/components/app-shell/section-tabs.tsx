import Link from "next/link";
import { BOOKS, CLOSING_TABS } from "./nav-items";

type Section = "actions" | "books" | "closing";
type SectionTab = { key: string; label: string; href: string };

const TABS: Record<Section, { label: string; items: readonly SectionTab[] }> = {
  actions: {
    label: "要対応の種類",
    items: [{ key: "all", label: "要対応に戻る", href: "/actions" }],
  },
  books: {
    label: `${BOOKS.label}の種類`,
    items: [
      { key: "transactions", label: "取引", href: "/books?tab=transactions" },
      { key: "statements", label: "明細", href: "/books?tab=statements" },
      { key: "evidence", label: "証憑", href: "/books?tab=evidence" },
      { key: "reports", label: "損益・残高", href: "/books?tab=reports" },
    ],
  },
  closing: {
    label: "月次・決算の種類",
    items: CLOSING_TABS,
  },
};

/** Switch between existing screens that share one task-oriented navigation area. */
export function SectionTabs({
  section,
  current,
  year,
}: {
  section: Section;
  current: string;
  year?: number;
}) {
  const group = TABS[section];
  return (
    <SectionTabLinks
      label={group.label}
      items={
        section === "closing" && year !== undefined
          ? group.items.map((item) =>
              item.key === "year-end" || item.key === "filing"
                ? { ...item, href: `${item.href}&year=${year}` }
                : item,
            )
          : group.items
      }
      current={current}
      underline={section === "books"}
    />
  );
}

export function SectionTabLinks({
  label,
  items,
  current,
  underline = false,
  compact = false,
}: {
  label: string;
  items: readonly SectionTab[];
  current: string;
  underline?: boolean;
  compact?: boolean;
}) {
  return (
    <nav
      aria-label={label}
      className={`-mx-4 mb-4 flex overflow-x-auto px-4 md:mx-0 md:px-0 ${underline ? "gap-1 border-b border-border" : "gap-2"}`}
    >
      {items.map((item) => {
        const active = item.key === current;
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={`flex min-h-11 min-w-11 shrink-0 items-center justify-center text-sm font-bold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${
              underline
                ? `border-b-2 border-transparent ${compact ? "px-2 sm:px-3" : "px-3"} text-muted hover:text-text aria-[current=page]:border-text aria-[current=page]:text-text`
                : "rounded-full border border-border px-4 text-muted hover:border-border-2 hover:text-text aria-[current=page]:border-text aria-[current=page]:bg-track aria-[current=page]:text-text"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
