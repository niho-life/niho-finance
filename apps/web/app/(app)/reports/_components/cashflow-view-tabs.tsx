import type { ReportPeriod } from "@niho-finance/reports";
import { reportHref } from "../_lib/query";
import { ReportSwitch } from "./report-switch";
import { loadCompanyFeatures } from "@/lib/data";

/** 計画 and 予実 are 資金計画・予算 of 使う機能 (10 §4.9); one opened by URL keeps its tab. */
export async function CashflowViewTabs({
  period,
  view,
  planParams,
}: {
  period: ReportPeriod;
  planParams?: { mode: string; prospects?: string };
  view: "actual" | "plan" | "budget";
}) {
  const { planning } = await loadCompanyFeatures();
  const tabs = cashflowViews(view, planning);
  if (tabs.length === 1) return null;
  return (
    <ReportSwitch
      label="資金繰りの見方"
      choices={tabs.map(({ value, label }) => ({
        label,
        href: reportHref("cashflow", period, {
          view: value,
          ...(value === "plan" ? planParams : {}),
        }),
        current: value === view,
      }))}
    />
  );
}

export function cashflowViews(view: "actual" | "plan" | "budget", planning: boolean) {
  const views = [
    { value: "actual", label: "実績と予定" },
    { value: "plan", label: "収支の見込み" },
    { value: "budget", label: "予実" },
  ] as const;
  return views.filter(({ value }) => planning || value === "actual" || value === view);
}
