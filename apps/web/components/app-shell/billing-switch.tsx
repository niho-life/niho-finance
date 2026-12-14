import Link from "next/link";

const SECTIONS = [
  { key: "invoices", label: "書類一覧", href: "/invoices" },
  { key: "recurring", label: "定期請求", href: "/invoices/recurring" },
  { key: "payables", label: "支払", href: "/payables" },
] as const;

export type BillingSection = (typeof SECTIONS)[number]["key"];

/**
 * 請求書 / 定期請求 / 支払 above the lists of 請求 (25 §5, 18 §14.5): all live under 請求 in the
 * navigation, so this switch moves between them (links, the URL is the truth). 請求書 is
 * `/invoices` but its `recurring` pages, which are 定期請求.
 */
export function BillingSwitch({ current }: { current: BillingSection }) {
  return (
    <nav aria-label="請求・見積の切り替え" className="mb-4">
      <ul className="inline-flex flex-wrap gap-1 rounded-[10px] bg-track p-1">
        {SECTIONS.map((section) => {
          const active = section.key === current;
          return (
            <li key={section.key}>
              <Link
                href={section.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex min-h-9 items-center rounded-lg px-4 text-[14px] font-bold ${
                  active ? "bg-surface text-text shadow-raised" : "text-muted hover:text-text"
                }`}
              >
                {section.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
