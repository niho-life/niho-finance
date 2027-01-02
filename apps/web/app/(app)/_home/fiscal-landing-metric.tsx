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

/** The height of the figures, so that the home does not move when they arrive. */
function Detail({ budgeted, children }: { budgeted: boolean; children: ReactNode }) {
  return (
    <span className={`block min-h-8 ${budgeted ? "min-[1000px]:min-h-16" : ""}`}>{children}</span>
  );
}

export function ForecastPlaceholder({
  budgeted,
  children,
}: {
  budgeted: boolean;
  children: ReactNode;
}) {
  return (
    <HomeMetric
      href={href}
      label="今期の見込み"
      value="—"
      detail={<Detail budgeted={budgeted}>{children}</Detail>}
    />
  );
}

function Figure({ label, metric }: { label: string; metric: FiscalLanding["profit"] }) {
  return (
    <span className="block">
      <span className="mr-2 inline-block">{label}</span>
      {metric.comparison?.kind === "budget" ? (
        <span className="inline-block">{landingDifference(metric, false)}</span>
      ) : null}
    </span>
  );
}

export async function FiscalLandingMetric({
  prisma,
  today,
  source,
  budgeted,
}: {
  budgeted: boolean;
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
    return <ForecastPlaceholder budgeted={budgeted}>集計できませんでした</ForecastPlaceholder>;
  }
  if (!landing) return null;
  if (landing.state === "starting")
    return (
      <ForecastPlaceholder budgeted={budgeted}>
        帳簿が始まって 1 か月たつと出ます
      </ForecastPlaceholder>
    );
  const { profit, sales } = landing;
  return (
    <HomeMetric
      href={href}
      label="今期の見込み"
      value={formatAmountDisplay(profit.certain)}
      unit="円"
      detail={
        <Detail budgeted={budgeted}>
          <Figure label="利益（税引前）" metric={profit} />
          <Figure label={`売上 ${formatAmountDisplay(sales.certain)} 円`} metric={sales} />
        </Detail>
      }
    />
  );
}
