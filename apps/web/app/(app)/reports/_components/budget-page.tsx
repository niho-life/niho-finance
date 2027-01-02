import { payrollVisibility } from "@/lib/authz";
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
import { formatAmountDisplay, formatPeriod, withDisplayMinus } from "@/lib/format";
import { BUDGET_LABELS, budgetCellValues, budgetRows } from "../_lib/budget-view";
import { reportHref } from "../_lib/query";
import { CashflowViewTabs } from "./cashflow-view-tabs";
import { Note } from "./notices";
import { ReportSwitch } from "./report-switch";
import { ReportsFrame } from "./reports-frame";
import { stickyCell, WideHead, WideRow, WideTable } from "./wide-table";

function formatCellValue(value: bigint | string | null) {
  return typeof value === "bigint" ? formatAmountDisplay(value) : withDisplayMinus(value ?? "—");
}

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
  const report = buildBudgetComparison(source, period, budget, await payrollVisibility());
  const labels = monthly ? report.columns.map((month) => month.label) : BUDGET_LABELS;
  const columns = `minmax(8rem,1.35fr) repeat(${labels.length}, minmax(6rem,1fr))`;
  return (
    <ReportsFrame
      tab="cashflow"
      source={source}
      period={period}
      segmentSwitch
      meta=""
      leadingControls={<CashflowViewTabs view="budget" period={period} />}
      hidden={{ view: "budget", mode: monthly ? "monthly" : "total" }}
      controls={
        report.hasBudget ? (
          <ReportSwitch
            label="予実の表示"
            choices={[
              { mode: "total", label: "累計" },
              { mode: "monthly", label: "月ごと" },
            ].map(({ mode, label }) => ({
              label,
              href: reportHref("cashflow", period, { view: "budget", mode }),
              current: monthly === (mode === "monthly"),
            }))}
          />
        ) : null
      }
      exportable={report.hasBudget}
      exportParams={{ view: "budget", mode: monthly ? "monthly" : "total" }}
    >
      {!report.hasBudget ? (
        <>
          <p className="mb-2 text-sm">第 {period.fiscalYear.no} 期の予算がありません。</p>
          {editable ? (
            <Link
              className="text-sm font-bold underline underline-offset-4"
              href={reportHref("cashflow", period, { view: "plan", mode: "profit" })}
            >
              収支の見込みを予算として固める
            </Link>
          ) : null}
        </>
      ) : (
        <>
          <p className="mb-4 flex flex-wrap gap-x-3 gap-y-1 text-sm">
            <span>
              {formatPeriod(period.from, period.to)} の{monthly ? "予実" : "累計"}
            </span>
            {[
              { label: "売上高", value: report.sales.total },
              { label: "営業利益", value: report.operating.total },
            ].map(({ label, value }) => (
              <span key={label}>
                · {label}{" "}
                <strong className="num">予算比 {withDisplayMinus(value.ratio ?? "—")}</strong>
              </span>
            ))}
          </p>
          {monthly ? (
            <>
              <BudgetBars title="売上高" cells={report.sales.months} labels={labels} />
              <BudgetBars title="営業利益" cells={report.operating.months} labels={labels} />
              <Note>各月 · 予算 / 実績 / 差額 / 予算比</Note>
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
            {budgetRows(report).map(({ key, label, cells, total, marker, emphasis }) => (
              <WideRow
                key={key}
                columns={columns}
                className={emphasis ? "border-t border-border font-bold" : ""}
              >
                <span role="rowheader" className={`min-w-0 ${stickyCell()}`}>
                  {label}
                  {marker ? (
                    <span className="block text-[11px] font-bold text-warn">{marker}</span>
                  ) : null}
                </span>
                {monthly
                  ? cells.map((cell, index) => (
                      <Td key={labels[index]} align="right" className="text-xs">
                        {budgetCellValues(cell).map((value, item) => (
                          <span key={BUDGET_LABELS[item]} className="block">
                            {formatCellValue(value)}
                          </span>
                        ))}
                      </Td>
                    ))
                  : budgetCellValues(total).map((value, index) => (
                      <Td key={labels[index]} align="right">
                        {formatCellValue(value)}
                      </Td>
                    ))}
              </WideRow>
            ))}
          </WideTable>
        </>
      )}
    </ReportsFrame>
  );
}
