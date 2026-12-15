import type { ReportPeriod } from "@niho-finance/reports";
import Link from "next/link";
import { reportHref, type ExtraParams } from "../_lib/query";
import { REPORT_TAB_LABELS, type ReportTab } from "../_lib/tabs";
import { ReportSelect } from "./report-select";

const GROUPS = [
  { label: "決算書", tabs: ["balance-sheet", "income-statement", "monthly", "segments"] },
  { label: "お金", tabs: ["cash", "cashflow"] },
  { label: "帳簿", tabs: ["journal", "ledger", "breakdown"] },
] as const satisfies readonly { label: string; tabs: readonly ReportTab[] }[];

function linkClass(active: boolean) {
  return `block whitespace-nowrap rounded-full border px-3 py-1.5 text-[13px] font-bold ${active ? "border-text text-text" : "border-transparent text-muted hover:border-border hover:text-text"}`;
}

export function ReportTabs({
  current,
  period,
  statementParams,
}: {
  current: ReportTab;
  period: ReportPeriod;
  statementParams?: ExtraParams;
}) {
  const selected = current === "trial-balance" ? "balance-sheet" : current;
  const group = GROUPS.find(({ tabs }) => tabs.some((tab) => tab === selected)) ?? GROUPS[0];
  const link = (tab: ReportTab) => {
    const statement = tab === "balance-sheet" || tab === "income-statement";
    const common = statement ? statementParams : undefined;
    return reportHref(tab, period, {
      ...common,
      ...(statement && tab !== selected ? { compare: null } : {}),
    });
  };
  return (
    <nav aria-label="帳簿の種類" className="mb-4">
      <div className="md:hidden">
        <ReportSelect
          key={selected}
          current={link(selected)}
          groups={GROUPS.map(({ label, tabs }) => ({
            label,
            entries: tabs.map((tab) => ({ href: link(tab), label: REPORT_TAB_LABELS[tab] })),
          }))}
        />
      </div>
      <div className="hidden space-y-2 md:block">
        <ul aria-label="帳簿の群" className="flex flex-wrap gap-1">
          {GROUPS.map(({ label, tabs }) => (
            <li key={label}>
              <Link
                href={link(group.label === label ? selected : tabs[0])}
                aria-current={group.label === label ? "true" : undefined}
                className={linkClass(group.label === label)}
              >
                {label}
              </Link>
            </li>
          ))}
        </ul>
        <ul aria-label={group.label} className="flex flex-wrap gap-1 border-b border-border pb-2">
          {group.tabs.map((tab) => (
            <li key={tab}>
              <Link
                href={link(tab)}
                aria-current={current === tab ? "page" : undefined}
                className={linkClass(current === tab)}
              >
                {REPORT_TAB_LABELS[tab]}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
