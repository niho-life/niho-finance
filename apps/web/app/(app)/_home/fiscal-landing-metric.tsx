import { loadCashPlan } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import type { ReportSource, FiscalLanding } from "@niho-finance/reports";
import { unstable_rethrow } from "next/navigation";
import type { ReactNode } from "react";
import { payrollVisibility } from "@/lib/authz";
import { formatAmountDisplay } from "@/lib/format";
import { logEvent } from "@/lib/log";
import { outlookParams } from "../reports/_lib/cash-plan-view";
import { landingDifference } from "../reports/_lib/fiscal-landing";
import { reportHref } from "../reports/_lib/query";
import { HomeMetric } from "./home-metric";

const href = reportHref("cashflow", null, outlookParams("profit", false));

export function ForecastPlaceholder({ children }: { children: ReactNode }) {
  return (
    <HomeMetric
      href={href}
      label="今期の見込み"
      value="—"
      detail={<span className="block min-h-16">{children}</span>}
    />
  );
}

function budgetDifference(metric: FiscalLanding["profit"]) {
  return metric.comparison?.kind === "budget" ? " · " + landingDifference(metric) : null;
}

export async function FiscalLandingMetric({
  prisma,
  today,
  source,
}: {
  prisma: Parameters<typeof loadCashPlan>[0];
  today: CalendarDate;
  source: ReportSource;
}) {
  let landing: FiscalLanding | null;
  try {
    ({ landing } = await loadCashPlan(prisma, today, source, 12, {
      ...(await payrollVisibility()),
      customerDetail: false,
      prospects: false,
    }));
  } catch (error) {
    unstable_rethrow(error);
    logEvent("ERROR", "home.fiscal_landing.failed", {
      name: error instanceof Error ? error.name : "UnknownError",
    });
    return <ForecastPlaceholder>集計できませんでした</ForecastPlaceholder>;
  }
  if (!landing) return null;
  if (landing.state === "starting")
    return <ForecastPlaceholder>帳簿が始まって 1 か月たつと出ます</ForecastPlaceholder>;
  const { profit, sales } = landing;
  return (
    <HomeMetric
      href={href}
      label="今期の見込み"
      value={formatAmountDisplay(profit.certain)}
      unit="円"
      detail={
        <span className="block min-h-16">
          <span className="block">利益（税引前）{budgetDifference(profit)}</span>
          <span className="block">
            売上 {formatAmountDisplay(sales.certain)} 円{budgetDifference(sales)}
          </span>
        </span>
      }
    />
  );
}
