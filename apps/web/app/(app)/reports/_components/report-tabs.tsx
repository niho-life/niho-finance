import type { ReportPeriod } from "@niho-finance/reports";
import Link from "next/link";
import { reportHref, type ExtraParams } from "../_lib/query";
import { REPORT_TAB_LABELS, type ReportTab } from "../_lib/tabs";
import { ReportSelect } from "./report-select";

const GROUPS = [
  { label: "決算書", tabs: ["balance-sheet", "income-statement", "segments"] },
  { label: "資金", tabs: ["cash", "cashflow", "receipts", "aging"] },
  { label: "帳簿", tabs: ["journal", "ledger", "breakdown"] },
] as const satisfies readonly { label: string; tabs: readonly ReportTab[] }[];

function chipClass(active: boolean) {
  return `flex min-h-11 items-center whitespace-nowrap rounded-full border px-3 py-1.5 text-[13px] font-bold ${active ? "border-text bg-text text-white" : "border-border bg-surface text-muted hover:text-text"}`;
}

export function ReportTabs({
  current,
  showSegments,
  showReceipts,
  period,
  statementParams,
}: {
  current: ReportTab;
  showSegments: boolean;
  showReceipts: boolean;
  period: ReportPeriod;
  statementParams?: ExtraParams;
}) {
  const selected =
    current === "receipts" && !showReceipts
      ? "cash"
      : current === "trial-balance" || (current === "segments" && !showSegments)
        ? "balance-sheet"
        : current;
  const groups = GROUPS.map(({ label, tabs }) => ({
    label,
    tabs: tabs.filter(
      (tab) => (showSegments || tab !== "segments") && (showReceipts || tab !== "receipts"),
    ),
  }));
  const group = groups.find(({ tabs }) => tabs.some((tab) => tab === selected)) ?? groups[0]!;
  const link = (tab: ReportTab) => {
    const statement = tab === "balance-sheet" || tab === "income-statement";
    const common = statement ? statementParams : undefined;
    return reportHref(tab, period, {
      ...common,
      ...(statement && tab !== selected ? { compare: null } : {}),
    });
  };
  const fixedAssets = (
    <Link
      href="/closing/assets"
      className="block py-1 text-[13px] text-muted underline decoration-border-2 underline-offset-[3px] hover:text-text"
    >
      固定資産台帳は 月次・決算 › 固定資産
    </Link>
  );
  const labelOf = (tab: ReportTab) => (tab === "ledger" ? "元帳" : REPORT_TAB_LABELS[tab]);
  return (
    <nav aria-label="帳簿の種類" className="mb-4">
      <div className="md:hidden">
        <ReportSelect
          key={selected}
          current={link(selected)}
          groups={groups.map(({ label, tabs }) => ({
            label,
            entries: tabs.map((tab) => ({ href: link(tab), label: labelOf(tab) })),
          }))}
        />
        {group.label === "帳簿" ? fixedAssets : null}
      </div>
      <div className="hidden space-y-2 md:block">
        <ul aria-label="帳簿の群" className="flex flex-wrap gap-1">
          {groups.map(({ label, tabs }) => (
            <li key={label}>
              <Link
                href={link(group.label === label ? selected : tabs[0]!)}
                aria-current={group.label === label ? "true" : undefined}
                className="flex min-h-11 items-center rounded-lg px-2.5 py-1.5 text-sm whitespace-nowrap text-muted hover:text-text aria-[current=true]:bg-surface-2 aria-[current=true]:font-bold aria-[current=true]:text-text"
              >
                {label}
              </Link>
            </li>
          ))}
        </ul>
        <ul aria-label={group.label} className="flex flex-wrap items-center gap-1.5">
          {group.tabs.map((tab) => (
            <li key={tab}>
              <Link
                href={link(tab)}
                aria-current={current === tab ? "page" : undefined}
                className={chipClass(current === tab)}
              >
                {labelOf(tab)}
              </Link>
            </li>
          ))}
          {group.label === "帳簿" ? <li className="ml-1">{fixedAssets}</li> : null}
        </ul>
      </div>
    </nav>
  );
}
