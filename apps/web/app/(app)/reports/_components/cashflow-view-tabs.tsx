import type { ReportPeriod } from "@niho-finance/reports";
import { reportHref } from "../_lib/query";
import { ReportSwitch } from "./report-switch";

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
    <ReportSwitch
      label="資金繰りの見方"
      choices={tabs.map(({ value, label }) => ({
        label,
        href: reportHref("cashflow", period, { view: value }),
        current: value === view,
      }))}
    />
  );
}
