import { countPendingWalletTransactions, loadCashflowInputs } from "@niho-finance/db";
import {
  forecastStartDate,
  type CashflowForecast,
  type MonthlyCashflow,
} from "@niho-finance/reports";
import type { Metadata } from "next";
import Link from "next/link";
import { InfoButton } from "@/components/ui/info-button";
import { formatAmountDisplay, formatDate, formatYenDisplay } from "@/lib/format";
import { BudgetPage } from "../_components/budget-page";
import { CashPlanPage } from "../_components/cash-plan-page";
import { loadCompanyFeatures } from "@/lib/data";
import { CashflowViewTabs } from "../_components/cashflow-view-tabs";
import { ForecastChart } from "../_components/forecast-chart";
import { NoFiscalYear } from "../_components/empty";
import { MonthlyCashflowTable } from "../_components/monthly-cashflow-table";
import { SectionHeading } from "../_components/notices";
import { ReportsFrame } from "../_components/reports-frame";
import { cashflowNoteStatus, cashflowNoteText, negativeWarning } from "../_lib/cashflow-text";
import { loadCashflowReport } from "../_lib/load-cashflow-report";
import { loadReports, parseReportParams, reportHref, resolvePeriodOrNull } from "../_lib/query";

export const metadata: Metadata = { title: "資金繰り" };

function Figures({ chart, monthly }: { chart: CashflowForecast; monthly: MonthlyCashflow }) {
  const lowest = monthly.columns
    .filter((month) => month.kind === "planned")
    .reduce<(typeof monthly.columns)[number] | null>(
      (minimum, month) => (minimum === null || month.closing < minimum.closing ? month : minimum),
      null,
    );
  const items = [
    { key: "opening", label: "今日の現預金", value: chart.opening.total, date: chart.start },
    { key: "lowest", label: "最低の月末残高", value: lowest?.closing, date: lowest?.to },
    { key: "final", label: "3 か月後", value: chart.final.balance, date: chart.final.date },
  ];
  return (
    <dl className="grid gap-2 sm:grid-cols-3 sm:gap-4">
      {items.map(({ key, label, value, date }) => (
        <div key={key} className="flex min-w-0 items-baseline justify-between gap-3 sm:block">
          <dt className="text-xs text-muted">{label}</dt>
          <dd className="sm:mt-0.5">
            <span
              className={`num text-xl leading-snug font-extrabold sm:text-2xl ${key === "lowest" && (value ?? 0n) < 0n ? "text-danger" : ""}`}
            >
              {formatAmountDisplay(value)}
            </span>
            {value !== undefined ? (
              <span className="ml-0.5 text-[11px] font-semibold text-muted">円</span>
            ) : null}
            {date ? (
              <span className="num ml-1.5 text-xs text-muted">{formatDate(date)}</span>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default async function CashflowPage({ searchParams }: PageProps<"/reports/cashflow">) {
  const { prisma, source, today } = await loadReports();
  const params = parseReportParams(await searchParams, source);
  const period = resolvePeriodOrNull(source, params.query, today);
  if (!period) return <NoFiscalYear />;
  const features = await loadCompanyFeatures();
  if (params.budget)
    return (
      <BudgetPage prisma={prisma} source={source} period={period} monthly={params.budgetMonthly} />
    );
  if (params.cashPlan)
    return (
      <CashPlanPage
        prisma={prisma}
        source={source}
        period={period}
        today={today}
        mode={params.cashPlanMode}
        prospects={params.prospects && features.customers}
      />
    );

  const start = forecastStartDate(source.fiscalYears, today);
  const [{ chart, monthly }, pending] = await Promise.all([
    loadCashflowReport(source, start, (date, days) =>
      loadCashflowInputs(prisma, { start: date, days }),
    ),
    countPendingWalletTransactions(prisma, start),
  ]);
  const notes = chart.notes.map((note) => {
    const { key, href } = cashflowNoteText(note);
    return { key, href, status: cashflowNoteStatus(note) };
  });
  const unpaidCards = chart.notes.filter((note) => note.kind === "cardUnpaid").length;
  const excluded = [
    pending > 0 ? `未処理の明細 ${pending.toLocaleString("ja-JP")} 件` : null,
    unpaidCards > 0 ? `カードの未払 ${unpaidCards.toLocaleString("ja-JP")} 口座` : null,
  ]
    .filter(Boolean)
    .join("・");
  return (
    <ReportsFrame
      tab="cashflow"
      source={source}
      period={period}
      conditions={false}
      meta={
        <span>
          {formatDate(chart.start)} 時点{excluded ? ` · ${excluded}を除く` : ""}
        </span>
      }
      leadingControls={<CashflowViewTabs view="actual" period={period} />}
      exportParams={{ view: "actual" }}
      exportable
    >
      <div className="flex flex-col gap-5">
        <Figures chart={chart} monthly={monthly} />
        {chart.firstNegative ? (
          <div role="alert" className="rounded-card bg-danger-soft px-3 py-2.5 text-sm text-danger">
            <p className="font-bold">{negativeWarning(chart.firstNegative, formatYenDisplay)}</p>
            {features.planning ? (
              <p>
                <Link
                  href={reportHref("cashflow", period, { view: "plan" })}
                  className="font-semibold underline underline-offset-4"
                >
                  収支の見込みで見る
                </Link>
              </p>
            ) : null}
          </div>
        ) : null}
        <section aria-labelledby="cashflow-curve">
          <SectionHeading id="cashflow-curve">90 日の線</SectionHeading>
          <ForecastChart forecast={chart} size="report" />
        </section>
        <section aria-labelledby="cashflow-months">
          <SectionHeading id="cashflow-months">
            月ごと
            <InfoButton label="月ごと">
              実績は現預金の仕訳から、予定は入金待ちの請求・支払予定・定期取引・給与・納付の期限から集計します。
              {features.planning ? "見込みの入出金は「収支の見込み」で足せます。" : null}
            </InfoButton>
          </SectionHeading>
          <MonthlyCashflowTable report={monthly} />
        </section>
        {notes.length > 0 ? (
          <details id="cashflow-notes" className="text-sm">
            <summary className="cursor-pointer font-semibold">予測の条件</summary>
            <ul className="mt-2 space-y-2 text-muted">
              {notes.map((note) => (
                <li key={note.key}>
                  {note.status}
                  {note.href ? (
                    <>
                      {" "}
                      <Link className="font-semibold underline" href={note.href}>
                        定期取引の設定
                      </Link>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </ReportsFrame>
  );
}
