import { loadFrozenBudget } from "@niho-finance/db";
import {
  buildBudgetComparison,
  type BudgetCell,
  type ReportPeriod,
  type ReportSource,
} from "@niho-finance/reports";
import Link from "next/link";
import { Td } from "@/components/ui/table";
import { currentUser } from "@/lib/authz";
import { formatAmountDisplay, withDisplayMinus } from "@/lib/format";
import { reportHref } from "../_lib/query";
import { CashflowViewTabs } from "./cashflow-view-tabs";
import { Note, SectionHeading } from "./notices";
import { ReportsFrame } from "./reports-frame";
import { stickyCell, WideHead, WideRow, WideTable } from "./wide-table";

function BudgetBars({
  cells,
  labels,
  title,
}: {
  cells: BudgetCell[];
  labels: string[];
  title: string;
}) {
  const absolute = (amount: bigint) => (amount < 0n ? -amount : amount);
  const max = cells
    .flatMap((cell) => [absolute(cell.budget), absolute(cell.actual)])
    .reduce((peak, amount) => (amount > peak ? amount : peak), 1n);
  return (
    <div className="mb-4 max-w-full overflow-x-auto">
      <table aria-label={`${title}の月次予実`} className="w-full">
        <thead>
          <tr>
            <th className="min-w-24 px-3 text-left text-sm">{title}</th>
            {labels.map((label) => (
              <th key={label} className="min-w-20 p-2 text-center text-xs text-muted">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row" className="px-3 text-left text-xs">
              予算
            </th>
            {cells.map((cell, index) => (
              <td key={index} className="p-1 text-right text-xs">
                <div
                  aria-hidden
                  className="h-1 rounded bg-border-2"
                  style={{ width: `${(absolute(cell.budget) * 100n) / max}%` }}
                />
                {formatAmountDisplay(cell.budget)}
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row" className="px-3 text-left text-xs">
              実績
            </th>
            {cells.map((cell, index) => (
              <td key={index} className="p-1 text-right text-xs">
                <div
                  aria-hidden
                  className="h-1 rounded bg-primary"
                  style={{ width: `${(absolute(cell.actual) * 100n) / max}%` }}
                />
                {formatAmountDisplay(cell.actual)}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export async function BudgetPage({
  prisma,
  source,
  period,
  monthly,
}: {
  prisma: Parameters<typeof loadFrozenBudget>[0];
  source: ReportSource;
  period: ReportPeriod;
  monthly: boolean;
}) {
  const [budget, actor] = await Promise.all([
    loadFrozenBudget(prisma, period.fiscalYear.id),
    currentUser(),
  ]);
  const editable = actor.state !== "unregistered" && actor.role !== "viewer";
  const report = buildBudgetComparison(source, period, budget);
  const compareLabels = ["予算", "実績", "差額", "予算比"];
  const labels = monthly ? report.columns.map((month) => month.label) : compareLabels;
  const columns = `minmax(8rem,1.35fr) repeat(${labels.length}, minmax(6rem,1fr))`;
  return (
    <ReportsFrame
      tab="cashflow"
      source={source}
      period={period}
      segmentSwitch
      hidden={{ view: "budget", mode: monthly ? "monthly" : "total" }}
      exportable={false}
    >
      <CashflowViewTabs view="budget" period={period} />
      <SectionHeading id="budget">予実</SectionHeading>
      {!report.hasBudget ? (
        <>
          <p className="mb-2 text-sm">第 {period.fiscalYear.no} 期の予算がありません。</p>
          {editable ? (
            <Link
              className="text-sm font-bold underline underline-offset-4"
              href={reportHref("cashflow", period, { view: "plan", mode: "profit" })}
            >
              計画を予算として固める
            </Link>
          ) : null}
        </>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <dl className="flex flex-wrap gap-x-6 gap-y-2">
              {[
                { label: "売上高", value: report.sales.total },
                { label: "営業利益", value: report.operating.total },
              ].map(({ label, value }) => (
                <div key={label}>
                  <dt className="text-xs text-muted">{label}の予算比</dt>
                  <dd className="num text-lg font-bold">{withDisplayMinus(value.ratio ?? "—")}</dd>
                </div>
              ))}
            </dl>
            <nav aria-label="予実の表示" className="flex gap-2">
              {[
                { mode: "total", label: "累計" },
                { mode: "monthly", label: "月ごと" },
              ].map(({ mode, label }) => (
                <Link
                  key={mode}
                  href={reportHref("cashflow", period, { view: "budget", mode })}
                  aria-current={monthly === (mode === "monthly") ? "page" : undefined}
                  className="rounded-md border border-border px-3 py-1 text-sm aria-[current=page]:border-text aria-[current=page]:font-bold"
                >
                  {label}
                </Link>
              ))}
            </nav>
          </div>
          {monthly ? (
            <>
              <BudgetBars title="売上高" cells={report.sales.months} labels={labels} />
              <BudgetBars title="営業利益" cells={report.operating.months} labels={labels} />
              <Note>各月のセルは予算、実績、差額、予算比の順です。</Note>
            </>
          ) : null}
          <WideTable label="科目別の予実" minWidth={135 + labels.length * 111}>
            <WideHead columns={columns}>
              <span role="columnheader" className={stickyCell({ background: "surface-2" })}>
                科目（円）
              </span>
              {labels.map((label) => (
                <span role="columnheader" key={label} className="text-right">
                  {label}
                </span>
              ))}
            </WideHead>
            {report.rows.map(({ account, values, total }) => {
              const marker =
                account.kind === "expense" && total.difference > 0n
                  ? "予算超過"
                  : account.kind === "revenue" && total.difference < 0n
                    ? "予算未達"
                    : null;
              return (
                <WideRow key={account.id} columns={columns}>
                  <span role="rowheader" className={`min-w-0 ${stickyCell()}`}>
                    {account.name}
                    {marker ? (
                      <span className="block text-[11px] font-bold text-warn">{marker}</span>
                    ) : null}
                  </span>
                  {monthly
                    ? values.map((amount, index) => (
                        <Td key={index} align="right" className="text-xs">
                          {[
                            formatAmountDisplay(amount.budget),
                            formatAmountDisplay(amount.actual),
                            formatAmountDisplay(amount.difference),
                            withDisplayMinus(amount.ratio ?? "—"),
                          ].map((value, index) => (
                            <span key={index} className="block">
                              {value}
                            </span>
                          ))}
                        </Td>
                      ))
                    : [
                        formatAmountDisplay(total.budget),
                        formatAmountDisplay(total.actual),
                        formatAmountDisplay(total.difference),
                        withDisplayMinus(total.ratio ?? "—"),
                      ].map((value, index) => (
                        <Td key={index} align="right">
                          {value}
                        </Td>
                      ))}
                </WideRow>
              );
            })}
          </WideTable>
        </>
      )}
    </ReportsFrame>
  );
}
