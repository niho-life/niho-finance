import { loadCashPlan } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { slashPeriod, type ReportPeriod, type ReportSource } from "@niho-finance/reports";
import Link from "next/link";
import { Td } from "@/components/ui/table";
import { currentUser } from "@/lib/authz";
import { formatAmountDisplay } from "@/lib/format";
import { cashPlanViewRows, type CashPlanMode } from "../_lib/cash-plan-view";
import { reportHref } from "../_lib/query";
import { CashPlanAdd, CashPlanEdit } from "./cash-plan-controls";
import { FreezeBudget } from "./freeze-budget";
import { CashflowViewTabs } from "./cashflow-view-tabs";
import { Note, SectionHeading } from "./notices";
import { ReportsFrame } from "./reports-frame";
import { stickyCell, WideHead, WideRow, WideTable } from "./wide-table";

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
  const [data, user] = await Promise.all([loadCashPlan(prisma, today, source), currentUser()]);
  const editable = user.state !== "unregistered" && user.role !== "viewer";
  const choices = {
    accounts: data.source.accounts
      .filter((item) => item.isActive && (item.kind === "expense" || item.kind === "revenue"))
      .map(({ id, name }) => ({ id, name })),
    partners: data.source.partners,
    segments: data.source.segments
      .filter((item) => item.isActive)
      .map(({ id, name }) => ({ id, name })),
  };
  const { view } = data;
  const rows = cashPlanViewRows(view, mode, !editable);
  const lines = new Map(data.lines.map((line) => [line.id, line]));
  const css = `minmax(7rem,1.25fr) repeat(${view.columns.length}, minmax(7rem,1fr))`;
  const firstPlan = view.columns.findIndex((column) => !column.actual && column.closing !== null);
  return (
    <ReportsFrame
      tab="cashflow"
      source={source}
      period={period}
      conditions={false}
      meta={`${slashPeriod(data.start, data.end)}（12か月） · 起点 今日`}
      exportable
      exportParams={{ view: "plan", mode }}
    >
      <CashflowViewTabs view="plan" period={period} />
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="計画の表示" className="flex gap-2">
          {(["cash", "profit"] as const).map((value) => (
            <Link
              key={value}
              href={reportHref("cashflow", period, { view: "plan", mode: value })}
              aria-current={value === mode ? "page" : undefined}
              className={`rounded-md border px-3 py-1 text-sm ${value === mode ? "border-text font-bold" : "border-border text-muted"}`}
            >
              {value === "cash" ? "資金" : "損益"}
            </Link>
          ))}
        </nav>
        {editable ? (
          <div className="flex flex-wrap gap-2">
            <CashPlanAdd choices={choices} month={today.slice(0, 7)} />
            {mode === "profit" ? (
              <FreezeBudget
                current={period.fiscalYear.no}
                years={source.fiscalYears
                  .filter((year) => year.status !== "closed")
                  .map((year) => year.no)}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {mode === "cash" ? (
        <dl className="mb-4 grid gap-2 sm:grid-cols-3">
          {[
            { label: "今日の現預金", value: data.opening },
            {
              label: view.lowest ? `最低の月末残高（${view.lowest.label}）` : "最低の月末残高",
              value: view.lowest?.closing,
            },
            { label: "計画の最終残高", value: view.final },
          ].map(({ label, value }) => (
            <div key={label} className="flex justify-between gap-2 sm:block">
              <dt className="text-xs text-muted">{label}</dt>
              <dd className="num text-xl font-bold">{formatAmountDisplay(value)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {mode === "cash" && view.firstNegative ? (
        <p role="alert" className="mb-3 text-sm font-bold text-danger">
          {view.firstNegative.label} の月末に現預金が 0 円を割る見込みです。
        </p>
      ) : null}
      {data.suppressed.length > 0 ? (
        <Note>給与と重なる定期取引は給与の行に含めています。{data.suppressed.join("、")}</Note>
      ) : null}
      <SectionHeading id="cash-plan-grid">
        {mode === "cash" ? "月ごとの資金計画" : "月ごとの損益計画"}
      </SectionHeading>
      <WideTable
        label={mode === "cash" ? "資金計画" : "損益計画"}
        minWidth={132 + view.columns.length * 120}
      >
        <WideHead columns={css}>
          <span role="columnheader" className={stickyCell({ background: "surface-2" })}>
            項目（円）
          </span>
          {view.columns.map((column, index) => (
            <span
              key={column.key}
              role="columnheader"
              className={`text-right ${firstPlan === index ? "border-l border-border-2 pl-2" : ""}`}
            >
              {column.label}
              {column.actual ? <span className="ml-1">実績</span> : null}
            </span>
          ))}
        </WideHead>
        {rows.map((row) => {
          const line = row.assumptionId ? lines.get(row.assumptionId) : undefined;
          return (
            <WideRow
              key={row.key}
              columns={css}
              className={row.detail ? "" : "border-t border-border font-bold"}
            >
              <span role="rowheader" className={`min-w-0 ${stickyCell()}`}>
                {line && editable ? <CashPlanEdit line={line} choices={choices} /> : row.label}
                {row.sourceHref && !line && (editable || row.sourceHref !== "/payroll") ? (
                  <Link
                    href={row.sourceHref}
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
                    className={`${firstPlan === index ? "border-l border-border-2 pl-2" : ""} ${row.key === "closing" && (amount ?? 0n) < 0n ? "text-danger" : ""}`}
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
    </ReportsFrame>
  );
}
