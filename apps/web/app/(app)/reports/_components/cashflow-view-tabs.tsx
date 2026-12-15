import Link from "next/link";
import type { ReportPeriod } from "@niho-finance/reports";
import { reportHref } from "../_lib/query";

export function CashflowViewTabs({
  period,
  view,
}: {
  period: ReportPeriod;
  view: "actual" | "plan" | "budget";
}) {
  const tabs = [
    { value: "actual", label: "実績と予定" },
    { value: "plan", label: "計画" },
    { value: "budget", label: "予実" },
  ] as const;
  return (
    <nav aria-label="資金繰りの見方" className="mb-4 flex flex-wrap gap-1 border-b border-border">
      {tabs.map(({ value, label }) => (
        <Link
          key={value}
          href={reportHref("cashflow", period, { view: value })}
          aria-current={value === view ? "page" : undefined}
          className={`border-b-2 px-3 py-2 text-sm font-bold ${value === view ? "border-text text-text" : "border-transparent text-muted hover:text-text"}`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
