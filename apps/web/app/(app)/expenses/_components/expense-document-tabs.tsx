import Link from "next/link";

const TABS = [
  ["payments", "支払", "/expenses"],
  ["purchase-order", "発注書", "/expenses?type=purchase-order"],
  ["payment-notice", "支払通知書", "/expenses?type=payment-notice"],
] as const;

export function ExpenseDocumentTabs({ active }: { active: (typeof TABS)[number][0] }) {
  return (
    <nav aria-label="経費・支払の種類" className="mb-4 flex flex-wrap border-b border-border">
      {TABS.map(([key, label, href]) => (
        <Link
          key={key}
          href={href}
          aria-current={key === active ? "page" : undefined}
          className="-mb-px border-b-2 border-transparent px-3 py-2 text-sm font-bold text-muted hover:text-text aria-[current=page]:border-primary aria-[current=page]:text-primary-ink"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
