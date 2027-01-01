import { payrollVisibility } from "@/lib/authz";
import {
  pendingJournalExport,
  DEADLINE_WINDOW_DAYS,
  listCalendarItems,
  loadReportSource,
} from "@niho-finance/db";
import { daysBetween } from "@niho-finance/ledger";
import {
  buildCashReport,
  buildTrialBalance,
  fiscalYearOn,
  periodSearchParams,
  resolveReportPeriod,
} from "@niho-finance/reports";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { loadActions } from "@/lib/actions";
import { loadShell, requireSetupReady } from "@/lib/shell";
import { formatAmountDisplay, formatDate } from "@/lib/format";
import { FirstMonthGuide } from "./_components/first-month-guide";
import { classifyHomeState } from "./_home/home-state";
import { HomeMetric } from "./_home/home-metric";
import { nextDeadlines } from "./_home/next-deadlines";

export const metadata: Metadata = { title: "ホーム" };

export default async function HomePage() {
  await requireSetupReady();
  const [prisma, shell, { books }] = await Promise.all([db(), loadShell(), loadCompanyFeatures()]);
  const { today } = shell;
  const [source, actions] = await Promise.all([
    books ? loadReportSource(prisma, await payrollVisibility()) : null,
    loadActions(today),
  ]);
  const dueSoon = actions.items.filter(({ dueDate }) => {
    if (!dueDate) return false;
    const days = daysBetween(today, dueDate);
    return days >= 0 && days <= DEADLINE_WINDOW_DAYS;
  }).length;
  const actionMetric = (
    <HomeMetric
      href="/actions"
      label="要対応"
      value={actions.total.toLocaleString("ja-JP")}
      unit="件"
      detail={`うち期限が 7 日以内 ${dueSoon.toLocaleString("ja-JP")} 件`}
    />
  );
  if (!source) {
    const pending = await prisma.journalEntry.count({ where: pendingJournalExport });
    const deadlines = nextDeadlines([], actions.items, false);
    return (
      <>
        <PageHeader title="ホーム" meta={shell.companyName ?? ""} />
        <section aria-label="状況" className="mb-6 grid gap-3 min-[600px]:grid-cols-2">
          {actionMetric}
          <HomeMetric
            href="/export"
            label="未渡しの仕訳"
            value={pending.toLocaleString("ja-JP")}
            unit="件"
          />
        </section>
        {deadlines.length > 0 && <Deadlines today={today} deadlines={deadlines} />}
      </>
    );
  }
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

function Deadlines({
  today,
  deadlines,
}: {
  today: string;
  deadlines: ReturnType<typeof nextDeadlines>;
}) {
  return (
    <section aria-labelledby="next-deadlines" className="mb-6 max-w-3xl">
      <h2 id="next-deadlines" className="mb-2 font-extrabold">
        次の期限
      </h2>
      {deadlines.length ? (
        <ul className="divide-y divide-border rounded-card border border-border">
          {deadlines.map(({ key, title, dueDate, href }) => (
            <li key={key}>
              <Link
                href={href}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2.5 text-sm hover:bg-surface-2"
              >
                <span className="line-clamp-2 min-w-0 break-words font-semibold" title={title}>
                  {title}
                </span>
                <time className="num text-muted" dateTime={dueDate}>
                  {dueDate < today ? "期限超過 · " : ""}
                  {formatDate(dueDate)}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">未完了の期限はありません</p>
      )}
    </section>
  );
}
