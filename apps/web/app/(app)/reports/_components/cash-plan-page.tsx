import { payrollVisibility, customerVisibility } from "@/lib/authz";
import { loadCashPlan, loadFrozenBudget } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { type ReportPeriod, type ReportSource } from "@niho-finance/reports";
import Link from "next/link";
import { Td } from "@/components/ui/table";
import { currentUser } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import { formatAmountDisplay, formatDate } from "@/lib/format";
import {
  cashPlanViewRows,
  outlookParams,
  outlookTitle,
  outlookNotices,
  lineStatus,
  type CashPlanMode,
} from "../_lib/cash-plan-view";
import { reportHref } from "../_lib/query";
import { SalesOutlookChart } from "./sales-outlook-chart";
import { CashPlanAdd, CashPlanEdit, OutlookBreakdown } from "./cash-plan-controls";
import { FreezeBudget } from "./freeze-budget";
import { CashflowViewTabs } from "./cashflow-view-tabs";
import { FiscalLanding } from "./fiscal-landing";
import { Note, SectionHeading } from "./notices";
import { ReportSwitch } from "./report-switch";
import { ReportsFrame } from "./reports-frame";
import { stickyCell, WideGroupRow, WideHead, WideRow, WideTable } from "./wide-table";

export async function CashPlanPage({
  prisma,
  source,
  period,
  today,
  mode,
  prospects,
}: {
  prisma: Parameters<typeof loadCashPlan>[0];
  source: ReportSource;
  period: ReportPeriod;
  today: CalendarDate;
  mode: CashPlanMode;
  prospects: boolean;
}) {
  const [visibility, user, features] = await Promise.all([
    payrollVisibility(),
    currentUser(),
    loadCompanyFeatures(),
  ]);
  const { customerDetail } = await customerVisibility(features.customers);
  const data = await loadCashPlan(prisma, today, source, 12, {
    ...visibility,
    customerDetail,
    prospects,
  });
  const editable =
    user.state !== "unregistered" && (user.role === "owner" || user.role === "accountant");
  const params = outlookParams(mode, prospects);
  const notices = outlookNotices(data, customerDetail);
  const budget =
    mode === "profit"
      ? (
          await Promise.all(
            source.fiscalYears
              .filter((year) => year.startDate <= data.end && year.endDate >= data.start)
              .map(async (year) => {
                const lines = await loadFrozenBudget(prisma, year.id);
                if (!lines.length) return [];
                return [
                  ...lines,
                  ...data.view.columns
                    .filter((column) => column.to >= year.startDate && column.from <= year.endDate)
                    .map((column) => ({ month: column.key, accountId: null })),
                ];
              }),
          )
        ).flat()
      : [];
  const choices = {
    accounts: data.source.accounts
      .filter((item) => item.isActive && (item.kind === "expense" || item.kind === "revenue"))
      .map(({ id, name }) => ({ id, name })),
    partners: data.source.partners,
    segments: data.source.segments
      .filter((item) => item.isActive)
      .map(({ id, name }) => ({ id, name })),
    showSegments: features.segments,
  };
  const { view } = data;
  const rows = cashPlanViewRows(view, mode, !visibility.payrollDetail, data.overlaps);
  const lines = new Map(data.lines.map((line) => [line.id, line]));
  const css = `var(--plan-label-width) repeat(${view.columns.length}, minmax(7rem,1fr))`;
  const firstPlan = view.columns.findIndex((column) => !column.actual && column.closing !== null);
  return (
    <ReportsFrame
      tab="cashflow"
      source={source}
      period={period}
      conditions={false}
      meta=""
      exportable
      exportParams={params}
      headerActions={
        editable ? (
          <>
            <CashPlanAdd
              choices={choices}
              month={today.slice(0, 7)}
              hires={Boolean(visibility.payrollDetail)}
            />
            {mode === "profit" ? (
              <FreezeBudget
                customers={features.customers}
                current={period.fiscalYear.no}
                years={source.fiscalYears
                  .filter((year) => year.status !== "closed")
                  .map((year) => year.no)}
              />
            ) : null}
          </>
        ) : null
      }
      leadingControls={
        <>
          <CashflowViewTabs view="plan" period={period} planParams={params} />
          <span className="text-xs text-muted">
            {data.start.slice(0, 7).replace("-", "/")} – {data.end.slice(0, 7).replace("-", "/")}
            （12 か月） · 起点 今日
          </span>
          <ReportSwitch
            label="収支の見込みの見方"
            choices={(["cash", "profit"] as const).map((value) => ({
              label: value === "cash" ? "資金" : "損益",
              href: reportHref("cashflow", period, outlookParams(value, prospects)),
              current: value === mode,
            }))}
          />
          {features.customers ? (
            <Link
              role="switch"
              aria-checked={prospects}
              href={reportHref("cashflow", period, outlookParams(mode, !prospects))}
              className="flex min-h-11 items-center gap-2 text-sm"
            >
              <span
                aria-hidden="true"
                className={`flex w-9 rounded-full p-1 ${prospects ? "justify-end bg-primary" : "bg-muted"}`}
              >
                <span className="size-3 rounded-full bg-surface" />
              </span>
              商談中も入れる
            </Link>
          ) : null}
        </>
      }
    >
      <FiscalLanding
        data={data}
        editable={editable}
        choices={choices}
        invoicing={features.invoicing}
        customerDetail={customerDetail}
      />
      {data.insuranceSettingsMissing ? (
        <p className="text-sm" role="alert">
          給与と採用時の会社負担保険料の予測には設定が必要です。
          {visibility.payrollDetail ? (
            <Link className="underline" href="/payroll/settings">
              給与の設定を開く
            </Link>
          ) : (
            "給与を扱う人が確かめます"
          )}
        </p>
      ) : null}
      {mode === "cash" ? (
        <>
          <SectionHeading>12 か月の資金</SectionHeading>
          <dl className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-x-10">
            {[
              {
                label: "今日の現預金",
                value: data.opening,
                date: formatDate(today),
                negative: false,
              },
              {
                label: "最低の月末残高",
                value: data.certainView.lowest?.closing,
                comparison: data.prospectView.lowest?.closing,
                date: data.certainView.lowest?.label,
                negative: (data.certainView.lowest?.closing ?? 0n) < 0n,
              },
              {
                label: "12 か月後の現預金",
                value: data.certainView.final,
                comparison: data.prospectView.final,
                date: view.columns.at(-1)?.label,
                negative: (data.certainView.final ?? 0n) < 0n,
              },
            ].map(({ label, value, date, negative, comparison }) => (
              <div key={label} className="grid grid-cols-[1fr_auto] items-baseline gap-2 sm:block">
                <dt className="text-xs text-muted">{label}</dt>
                <dd
                  className={`num text-[18px] leading-tight font-semibold ${negative ? "text-danger" : ""}`}
                >
                  {formatAmountDisplay(value)}
                  {value !== null && value !== undefined ? (
                    <span className="ml-0.5 text-xs">円</span>
                  ) : null}
                </dd>
                {data.hasProspects && comparison !== null && comparison !== undefined ? (
                  <dd className="col-span-2 text-xs text-muted">
                    商談中も入れると {formatAmountDisplay(comparison)} 円
                  </dd>
                ) : null}
                {date ? <dd className="hidden text-xs text-muted sm:block">{date}</dd> : null}
              </div>
            ))}
          </dl>
        </>
      ) : null}
      {mode === "cash" && view.firstNegative ? (
        <p role="alert" className="mb-3 text-sm font-bold text-danger">
          {view.firstNegative.label} 月末の現預金の見込み（
          {formatAmountDisplay(view.firstNegative.closing)} 円）
        </p>
      ) : null}
      {data.suppressed.length > 0 ? (
        <Note>給与に含む定期取引 · {data.suppressed.join("、")}</Note>
      ) : null}
      {data.contractOverlap.length > 0 ? (
        <Note>契約の予定を使用 · {data.contractOverlap.join("、")}</Note>
      ) : null}
      {mode === "profit" ? (
        <SalesOutlookChart
          view={view}
          salesAccounts={
            new Set(
              source.accounts
                .filter((account) => account.group === "sales")
                .map((account) => account.id),
            )
          }
          budget={budget}
          prospects={prospects}
        />
      ) : null}
      <div className="[--plan-label-width:7rem] md:[--plan-label-width:16rem]">
        <WideTable label={outlookTitle(mode)} minWidth={268 + view.columns.length * 112}>
          <WideHead columns={css}>
            <span role="columnheader" className={stickyCell({ background: "surface-2" })}>
              項目（円）
            </span>
            {view.columns.map((column, index) => (
              <span
                key={column.key}
                role="columnheader"
                className={`text-right ${firstPlan === index ? "pl-2" : ""}`}
              >
                {column.label}
                {column.closing !== null ? (
                  <span className="block text-[11px] font-normal text-muted">
                    {column.actual ? "実績" : "見込み"}
                  </span>
                ) : null}
              </span>
            ))}
          </WideHead>
          {rows.map((row) => {
            if (row.group) {
              return <WideGroupRow key={row.key}>{row.label}</WideGroupRow>;
            }
            const line = row.assumptionId ? lines.get(row.assumptionId) : undefined;
            const status = line ? lineStatus(data, line) : undefined;
            const href = row.sourceHref;
            const canOpenSource =
              href &&
              !line &&
              (editable || (href !== "/payroll" && !href.startsWith("/payables/contracts/")));
            return (
              <WideRow
                key={row.key}
                columns={css}
                className={row.detail ? "" : "border-t border-border font-bold"}
              >
                <span role="rowheader" className={`min-w-0 ${stickyCell()}`}>
                  {line && editable ? (
                    <CashPlanEdit
                      line={line}
                      choices={choices}
                      status={status}
                      overlapMonths={row.overlapMonths}
                    />
                  ) : row.layer ? (
                    <OutlookBreakdown label={row.label} items={row.items ?? []} />
                  ) : (
                    row.label
                  )}
                  {row.overlapMonths?.length ? (
                    <span className="block text-xs text-muted">重なっているかもしれません</span>
                  ) : null}
                  {status?.settled ? (
                    <span className="block text-xs text-muted">今月分は済み</span>
                  ) : null}
                  {canOpenSource ? (
                    <Link
                      href={href}
                      className="ml-1 hidden text-xs text-muted underline md:inline"
                    >
                      元を開く
                    </Link>
                  ) : null}
                </span>
                {row.values.map((amount, index) => {
                  const column = view.columns[index];
                  const difference = row.key === "closing" ? column?.difference : null;
                  return (
                    <Td
                      key={column?.key}
                      align="right"
                      className={`${firstPlan === index ? "pl-2" : ""} ${row.key === "closing" && (amount ?? 0n) < 0n ? "text-danger" : ""}`}
                    >
                      {formatAmountDisplay(amount)}
                      {difference !== null && difference !== undefined ? (
                        <span className="block text-xs font-normal text-muted">
                          月初の見込みとの差 {formatAmountDisplay(difference)}
                        </span>
                      ) : null}
                    </Td>
                  );
                })}
              </WideRow>
            );
          })}
        </WideTable>
      </div>
      <div className="mt-4">
        {notices.map(({ text, link }) => (
          <Note key={text}>
            {text}
            {link ? (
              <Link href={link.href} className="ml-2 inline-flex min-h-6 items-center underline">
                {link.label}
              </Link>
            ) : null}
          </Note>
        ))}
      </div>
    </ReportsFrame>
  );
}
