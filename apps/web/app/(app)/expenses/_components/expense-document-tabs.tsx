import { features } from "@/features";
import Link from "next/link";
import { loadCompanyFeatures } from "@/lib/data";

const TABS = [
  ["payments", "支払", "/expenses"],
  ["purchase-order", "発注書", "/expenses?type=purchase-order"],
  ["payment-notice", "支払通知書", "/expenses?type=payment-notice"],
] as const;

export function expenseDocumentTabs(active: (typeof TABS)[number][0], payables: boolean) {
  return active === "payments" && !payables ? [] : TABS;
}

/** 発注書 and 支払通知書 are 支払予定・振込 of 使う機能 (10 §4.9); one opened by URL keeps the row. */
export async function ExpenseDocumentTabs({ active }: { active: (typeof TABS)[number][0] }) {
  const tabs = expenseDocumentTabs(
    active,
    active !== "payments" || (await loadCompanyFeatures()).payables,
  ).filter(([key]) => key !== "payments" || features.some((feature) => feature.PaymentsPage));
  if (!tabs.length) return null;
  return (
    <nav aria-label="経費・支払の種類" className="mb-4 flex flex-wrap border-b border-border">
      {tabs.map(([key, label, href]) => (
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
