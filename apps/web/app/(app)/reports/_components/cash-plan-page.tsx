import { payrollVisibility } from "@/lib/authz";
import { loadCashPlan } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { type ReportPeriod, type ReportSource } from "@niho-finance/reports";
import Link from "next/link";
import { Td } from "@/components/ui/table";
import { currentUser } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import { formatAmountDisplay, formatDate } from "@/lib/format";
import { cashPlanViewRows, type CashPlanMode } from "../_lib/cash-plan-view";
import { reportHref } from "../_lib/query";
import { CashPlanAdd, CashPlanEdit } from "./cash-plan-controls";
import { FreezeBudget } from "./freeze-budget";
import { CashflowViewTabs } from "./cashflow-view-tabs";
import { Note } from "./notices";
import { ReportSwitch } from "./report-switch";
import { ReportsFrame } from "./reports-frame";
import { stickyCell, WideGroupRow, WideHead, WideRow, WideTable } from "./wide-table";

export async function CashPlanPage({
  prisma,
  source,
  period,
  today,
  mode,
}: {
  prisma: Parameters<typeof loadCashPlan>[0];
  source: ReportSource;
  period: ReportPeriod;
  today: CalendarDate;
  mode: CashPlanMode;
}) {
  const visibility = await payrollVisibility();
  const [data, user, features] = await Promise.all([
    loadCashPlan(prisma, today, source, 12, visibility),
    currentUser(),
    loadCompanyFeatures(),
  ]);
  const editable = user.state !== "unregistered" && user.role !== "viewer";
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
  const rows = cashPlanViewRows(view, mode, !visibility.payrollDetail);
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
      exportParams={{ view: "plan", mode }}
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
          <CashflowViewTabs view="plan" period={period} />
          <span className="text-xs text-muted">
            {data.start.slice(0, 7).replace("-", "/")} – {data.end.slice(0, 7).replace("-", "/")}
            （12 か月） · 起点 今日
          </span>
          <ReportSwitch
            label="計画の見方"
            choices={(["cash", "profit"] as const).map((value) => ({
              label: value === "cash" ? "資金" : "損益",
              href: reportHref("cashflow", period, { view: "plan", mode: value }),
              current: value === mode,
            }))}
          />
        </>
      }
    >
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
              value: view.lowest?.closing,
              date: view.lowest?.label,
              negative: (view.lowest?.closing ?? 0n) < 0n,
            },
            {
              label: "計画の最終残高",
              value: view.final,
              date: view.columns.at(-1)?.label,
              negative: (view.final ?? 0n) < 0n,
            },
          ].map(({ label, value, date, negative }) => (
            <div key={label} className="flex items-baseline justify-between gap-2 sm:block">
              <dt className="text-xs text-muted">{label}</dt>
              <dd
                className={`num text-[22px] leading-tight font-semibold sm:text-[26px] ${negative ? "text-danger" : ""}`}
              >
                {formatAmountDisplay(value)}
                {value !== null && value !== undefined ? (
                  <span className="ml-0.5 text-xs">円</span>
                ) : null}
              </dd>
              {date ? <dd className="hidden text-xs text-muted sm:block">{date}</dd> : null}
            </div>
          ))}
        </dl>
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
      <div className="[--plan-label-width:7rem] md:[--plan-label-width:16rem]">
        <WideTable
          label={mode === "cash" ? "資金計画" : "損益計画"}
          minWidth={268 + view.columns.length * 112}
        >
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
                    {column.actual ? "実績" : "計画"}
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
                  {line && editable ? <CashPlanEdit line={line} choices={choices} /> : row.label}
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
                          計画との差 {formatAmountDisplay(difference)}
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
    </ReportsFrame>
  );
}
