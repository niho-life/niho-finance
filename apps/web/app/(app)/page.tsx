import { loadCashflowInputs, loadReportSource, loadWalletStatus } from "@niho-finance/db";
import {
  buildCashflowForecast,
  buildCashReport,
  buildSegmentReport,
  buildTrialBalance,
  CASHFLOW_DAYS,
  fiscalYearOn,
  periodSearchParams,
  resolveReportPeriod,
  type ReportPeriod,
} from "@niho-finance/reports";
import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { DefaultWalletsPrompt } from "@/components/wallets/default-wallets-prompt";
import { db, loadActions, loadShell, requireSetupReady } from "@/lib/data";
import { formatMonth, formatPeriod } from "@/lib/format";
import { FirstMonthGuide } from "./_components/first-month-guide";
import { CashCard } from "./_home/cash-card";
import { CashflowCard } from "./_home/cashflow-card";
import { profitFigures, segmentBars } from "./_home/figures";
import { classifyHomeState } from "./_home/home-state";
import { HOME_MOBILE_ORDER } from "./_home/home-layout";
import { parseProfitPeriod, ProfitCard } from "./_home/profit-card";
import { ActionSummary } from "./_home/action-summary";
import { HomeActions } from "./_home/home-actions";
import { owedSummary } from "./_home/wallet-cards";

export const metadata: Metadata = { title: "ホーム" };

const REPORT_GRID = "grid gap-3.5 lg:grid-cols-2";
const HOME_GRID =
  "grid gap-3.5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:grid-rows-[auto_1fr_auto] lg:[grid-template-areas:'cash_actions'_'profit_actions'_'cashflow_cashflow']";

/**
 * ホーム (14-reports §9): how much money there is now, how this month or this year goes (`pl`), and
 * what to do. Everything is derived from the posted entries on the day of today (the first day of
 * the books before they start).
 */
export default async function HomePage({ searchParams }: PageProps<"/">) {
  await requireSetupReady();
  const profitPeriod = parseProfitPeriod((await searchParams).pl);
  const prisma = await db();
  const shell = await loadShell();
  const source = await loadReportSource(prisma);
  const { today } = shell;
  const homeState = classifyHomeState({
    hasPostedEntries: source.entries.some((entry) => entry.status === "posted"),
    hasActiveWallets: source.wallets.some((wallet) => wallet.isActive),
  });
  const fiscalYear = fiscalYearOn(source.fiscalYears, today);
  const asOf = fiscalYear && today < fiscalYear.startDate ? fiscalYear.startDate : today;
  const resolve = (query: Parameters<typeof resolveReportPeriod>[0]) =>
    resolveReportPeriod(query, source.fiscalYears, asOf);

  // 現預金 on `asOf`: the cash tab with this period shows the same total.
  const cashPeriod: ReportPeriod | null = fiscalYear
    ? resolve({ fy: fiscalYear.no, period: "custom", from: fiscalYear.startDate, to: asOf })
    : null;
  const cash =
    homeState !== "empty" && cashPeriod && source.wallets.some((wallet) => wallet.isActive)
      ? buildCashReport(source, cashPeriod, await loadWalletStatus(prisma, { through: asOf }))
      : null;
  // 損益 of the chosen period only.
  const period = resolve({ period: profitPeriod });
  const { total, counts, urgent } = await loadActions(today);
  // 資金繰り（90 日）from the same day as 現預金 (21-cashflow §5).
  const forecast =
    homeState !== "empty"
      ? buildCashflowForecast(
          source,
          await loadCashflowInputs(prisma, { start: asOf, days: CASHFLOW_DAYS }),
          { start: asOf, days: CASHFLOW_DAYS },
        )
      : null;

  const actions = <ActionSummary total={total} counts={counts} urgent={urgent} today={today} />;

  return (
    <>
      <PageHeader
        title="ホーム"
        meta={`${formatMonth(asOf)}${shell.fiscalYearNo ? ` · 第${shell.fiscalYearNo}期` : ""}`}
      />
      {homeState !== "normal" ? <FirstMonthGuide forceOpen /> : null}
      <HomeActions />
      {homeState !== "normal" ? <div className="mb-3.5">{actions}</div> : null}
      {homeState === "normal" ? <DefaultWalletsPrompt className="mb-3.5" /> : null}
      {homeState !== "empty" ? (
        <div className={homeState === "normal" ? HOME_GRID : REPORT_GRID}>
          {cash ? (
            <CashCard
              href={
                cashPeriod
                  ? `/reports/cash?${new URLSearchParams(periodSearchParams(cashPeriod)).toString()}`
                  : undefined
              }
              total={cash.total}
              asOf={asOf}
              owed={owedSummary(cash.otherWallets)}
              wallets={cash.wallets}
              className={
                homeState === "normal"
                  ? `${HOME_MOBILE_ORDER.cash} lg:order-none lg:[grid-area:cash]`
                  : undefined
              }
            />
          ) : null}
          {period ? (
            <ProfitCard
              period={profitPeriod}
              periodLabel={
                profitPeriod === "year"
                  ? `第${period.fiscalYear.no}期 ${formatPeriod(period.from, period.to)}`
                  : formatPeriod(period.from, period.to)
              }
              figures={profitFigures(buildTrialBalance(source, period), source)}
              bars={segmentBars(buildSegmentReport(source, period))}
              className={
                homeState === "normal"
                  ? `${HOME_MOBILE_ORDER.profit} lg:order-none lg:self-start lg:[grid-area:profit]`
                  : "lg:self-start"
              }
            />
          ) : null}
          {forecast ? (
            <CashflowCard
              forecast={forecast}
              className={
                homeState === "normal"
                  ? `${HOME_MOBILE_ORDER.cashflow} lg:order-none lg:[grid-area:cashflow]`
                  : "lg:col-span-2"
              }
            />
          ) : null}
          {homeState === "normal" ? (
            <div
              className={`${HOME_MOBILE_ORDER.actions} lg:order-none lg:self-start lg:[grid-area:actions]`}
            >
              {actions}
            </div>
          ) : null}
        </div>
      ) : (
        <p className="mb-3.5 rounded-xl border border-border px-5 py-4 text-[14px] text-muted">
          記録が始まると、ここに現預金・損益・資金繰りが出ます
        </p>
      )}
      {homeState === "normal" ? (
        <div className="mt-3.5">
          <FirstMonthGuide />
        </div>
      ) : null}
    </>
  );
}
