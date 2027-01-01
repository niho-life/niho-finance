import { payrollVisibility } from "@/lib/authz";
import { listCalendarItems, loadReportSource } from "@niho-finance/db";

import {
  buildCashReport,
  buildTrialBalance,
  fiscalYearOn,
  periodSearchParams,
  resolveReportPeriod,
} from "@niho-finance/reports";
import type { ReactNode } from "react";

import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import type { loadActions } from "@/lib/actions";
import type { loadShell } from "@/lib/shell";
import { formatAmountDisplay, formatDate } from "@/lib/format";
import { FirstMonthGuide } from "@/app/(app)/_components/first-month-guide";
import { classifyHomeState } from "@/app/(app)/_home/home-state";
import { Deadlines } from "./deadlines";
import { HomeMetric } from "@/app/(app)/_home/home-metric";
import { nextDeadlines } from "@/app/(app)/_home/next-deadlines";

export async function booksHome({
  shell,
  actionMetric,
  actions,
}: {
  shell: Awaited<ReturnType<typeof loadShell>>;
  actionMetric: ReactNode;
  actions: Awaited<ReturnType<typeof loadActions>>;
}) {
  const prisma = await db();
  const { today } = shell;
  const source = await loadReportSource(prisma, await payrollVisibility());
  const hasActiveWallets = source.wallets.some((wallet) => wallet.isActive);
  const homeState = classifyHomeState({
    hasPostedEntries: source.entries.some((entry) => entry.status === "posted"),
    hasActiveWallets,
  });
  const fiscalYear = fiscalYearOn(source.fiscalYears, today);
  const asOf = fiscalYear && today < fiscalYear.startDate ? fiscalYear.startDate : today;
  const cashPeriod = fiscalYear
    ? resolveReportPeriod(
        { fy: fiscalYear.no, period: "custom", from: fiscalYear.startDate, to: asOf },
        source.fiscalYears,
        asOf,
      )
    : null;
  const profitPeriod = resolveReportPeriod({ period: "month" }, source.fiscalYears, asOf);
  const cash =
    homeState !== "empty" && hasActiveWallets && cashPeriod
      ? buildCashReport(source, cashPeriod)
      : null;
  const profit =
    homeState !== "empty" && profitPeriod
      ? buildTrialBalance(source, profitPeriod).incomeStatement.netIncome
      : null;
  const deadlines =
    homeState === "empty"
      ? []
      : nextDeadlines(await listCalendarItems(prisma, await payrollVisibility()), actions.items);

  return (
    <>
      <PageHeader
        title="ホーム"
        meta={[
          shell.companyName,
          shell.fiscalYearNo ? `第${shell.fiscalYearNo}期` : null,
          formatDate(asOf),
        ]
          .filter(Boolean)
          .join(" · ")}
      />
      {homeState !== "normal" ? <FirstMonthGuide forceOpen /> : null}
      <section aria-label="状況" className="mb-6 grid gap-3 min-[600px]:grid-cols-3">
        {actionMetric}
        {homeState !== "empty" ? (
          <>
            <HomeMetric
              href={
                cashPeriod
                  ? `/reports/cash?${new URLSearchParams(periodSearchParams(cashPeriod))}`
                  : "/reports/cash"
              }
              label="現預金"
              value={formatAmountDisplay(cash?.total)}
              unit={cash ? "円" : undefined}
              detail={cash ? `${cash.wallets.length.toLocaleString("ja-JP")} 口座` : "集計なし"}
            />
            <HomeMetric
              href={
                profitPeriod
                  ? `/reports/income-statement?${new URLSearchParams(periodSearchParams(profitPeriod))}`
                  : "/reports/income-statement?period=month"
              }
              label="今月の利益"
              value={formatAmountDisplay(profit)}
              unit={profit === null ? undefined : "円"}
            />
          </>
        ) : null}
      </section>
      {homeState !== "empty" ? <Deadlines today={today} deadlines={deadlines} /> : null}
      {homeState === "normal" ? <FirstMonthGuide /> : null}
    </>
  );
}
