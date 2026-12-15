import type { ReportPeriod } from "@niho-finance/reports";
import { reportHref, type ExtraParams } from "../_lib/query";
import type { StatementTab } from "../_lib/tabs";
import { ReportSwitch } from "./report-switch";

export function StatementDisplaySwitch({
  tab,
  period,
  params,
  monthly = false,
}: {
  tab: StatementTab;
  period: ReportPeriod;
  params: ExtraParams;
  monthly?: boolean;
}) {
  return (
    <ReportSwitch
      label="表示"
      showLabel
      choices={[
        {
          label: "期間の合計",
          href: reportHref(tab, period, { ...params, display: null, detail: null }),
          current: !monthly,
        },
        {
          label: "月ごと",
          href: reportHref(tab, period, { ...params, display: "monthly" }),
          current: monthly,
        },
      ]}
    />
  );
}
