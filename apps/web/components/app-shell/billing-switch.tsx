import Link from "next/link";

const SECTIONS = [
  { key: "invoices", label: "書類一覧", href: "/invoices" },
  { key: "recurring", label: "定期請求", href: "/invoices/recurring" },
] as const;

export type BillingSection = (typeof SECTIONS)[number]["key"];

/**
 * 請求書と定期請求の一覧を切り替える。両方とも「売上・請求」の配下 (18 §14.5)。
 */
export function BillingSwitch({ current }: { current: BillingSection }) {
  return (
    <nav aria-label="請求書の種類" className="mb-4">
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
