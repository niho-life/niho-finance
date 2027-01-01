import { SectionTabLinks } from "./section-tab-links";
import { BOOKS, CLOSING_TABS } from "@/features/books-nav";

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
