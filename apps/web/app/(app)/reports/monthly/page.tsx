import type { MonthlyRow } from "@niho-finance/reports";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Td } from "@/components/ui/table";
import { formatAmountDisplay } from "@/lib/format";
import { AutoSubmitSelect } from "../_components/auto-submit-select";
import { COMPACT_CONTROL } from "../_components/condition-form";
import { DisclosureRows } from "../_components/disclosure-rows";
import { NoEntries, NoFiscalYear } from "../_components/empty";
import { Note } from "../_components/notices";
import { ReportsFrame } from "../_components/reports-frame";
import {
  stickyCell,
  WideGroupRow,
  WideHead,
  wideGrid,
  WideRow,
  WideTable,
} from "../_components/wide-table";
import { segmentName } from "../_lib/format";
import {
  buildMonthlyView,
  MONTHLY_COMPARISON_LABELS,
  type MonthlyView,
} from "../_lib/monthly-view";
import { loadReports, parseReportParams, reportHref, resolvePeriodOrNull } from "../_lib/query";

export const metadata: Metadata = { title: "月次推移" };

function AmountCells({
  row,
  view,
  className = "",
}: {
  row: MonthlyRow;
  view: MonthlyView;
  className?: string;
}) {
  return row.value.map((value, i) => {
    const compared = view.comparisonValue(row, i);
    return (
      <Td
        key={i}
        align="right"
        className={`${i === row.value.length - 1 ? "font-bold" : ""} ${className}`}
      >
        {formatAmountDisplay(value)}
        {view.comparisonLabel ? (
          <span className="relative block text-[11px] leading-tight font-normal text-muted">
            <span className="sr-only">前年同月との{view.comparisonLabel} </span>
            {typeof compared === "bigint" ? formatAmountDisplay(compared) : (compared ?? "—")}
          </span>
        ) : null}
      </Td>
    );
  });
}

/**
 * 月次推移 (14-reports §4): the income statement by month and the total. Groups open and close;
 * the table scrolls sideways inside its frame on narrow screens.
 */
export default async function MonthlyPage({ searchParams }: PageProps<"/reports/monthly">) {
  const { source, today } = await loadReports();
  const params = parseReportParams(await searchParams, source);
  const period = resolvePeriodOrNull(source, params.query, today);
  if (!period) return <NoFiscalYear />;

  const view = buildMonthlyView(source, period, params);
  const { report } = view;
  const formParams = { statement: view.statement, compare: view.comparison };
  const isBalanceSheet = view.statement === "balance-sheet";
  const count = report.columns.length + 1;
  const columns = `minmax(10rem,1.4fr) repeat(${count}, minmax(6.25rem,1fr))`;
  const minWidth = 160 + count * 100 + count * 12 + 28;

  const rows: ReactNode[] = [];
  const accountRow = (row: MonthlyRow) => (
    <WideRow key={row.key} columns={columns}>
      <span role="rowheader" className={`min-w-0 truncate ${stickyCell({ indent: 2 })}`}>
        {row.accountId ? (
          <Link
            href={reportHref("ledger", report.period, {
              account: row.accountId,
              adjustments: "include",
            })}
            className="underline-offset-4 hover:underline"
            prefetch={false}
          >
            {row.label}
          </Link>
        ) : (
          row.label
        )}
      </span>
      <AmountCells row={row} view={view} />
    </WideRow>
  );
  for (let i = 0; i < report.rows.length; i += 1) {
    const row = report.rows[i];
    if (!row) continue;
    if (row.kind === "section") {
      rows.push(<WideGroupRow key={row.key}>{row.label}</WideGroupRow>);
      continue;
    }
    if (row.kind === "group") {
      const children: ReactNode[] = [];
      while (report.rows[i + 1]?.kind === "account") {
        const account = report.rows[i + 1];
        if (account) children.push(accountRow(account));
        i += 1;
      }
      rows.push(
        <DisclosureRows
          key={row.key}
          style={wideGrid(columns)}
          labelClassName={`font-bold ${stickyCell()}`}
          label={row.label}
          labelIsToggle
          toggleLabel={`${row.label}の科目`}
          cells={<AmountCells row={row} view={view} className="text-muted" />}
          defaultOpen
        >
          {children}
        </DisclosureRows>,
      );
      continue;
    }
    if (row.kind === "account") {
      rows.push(accountRow(row));
      continue;
    }
    rows.push(
      <WideRow
        key={row.key}
        columns={columns}
        className={`font-bold ${row.kind === "total" ? "border-t border-t-border-2" : ""}`}
      >
        <span role="rowheader" className={`min-w-0 ${stickyCell()}`}>
          {row.label}
        </span>
        <AmountCells row={row} view={view} />
      </WideRow>,
    );
  }

  return (
    <ReportsFrame
      tab="monthly"
      source={source}
      period={report.period}
      segmentSwitch={!isBalanceSheet}
      linkParams={formParams}
      controls={
        <>
          <AutoSubmitSelect
            name="statement"
            aria-label="帳票"
            defaultValue={view.statement}
            className={COMPACT_CONTROL}
          >
            <option value="income-statement">損益計算書</option>
            <option value="balance-sheet">貸借対照表</option>
          </AutoSubmitSelect>
          {report.hasPriorYear ? (
            <AutoSubmitSelect
              name="compare"
              aria-label="前年同月"
              defaultValue={view.comparison}
              className={COMPACT_CONTROL}
            >
              {Object.entries(MONTHLY_COMPARISON_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </AutoSubmitSelect>
          ) : null}
        </>
      }
      exportParams={formParams}
      exportable={!report.empty}
    >
      {report.empty ? (
        <NoEntries />
      ) : (
        <>
          <Note>
            {report.period.segmentId
              ? `${segmentName(source.segments, report.period.segmentId)} · `
              : ""}
            {isBalanceSheet ? "月末残高（円）" : "期間損益（円）"}
            {view.comparisonLabel ? ` · 前年同月との${view.comparisonLabel}` : ""}
          </Note>
          <WideTable label="月次推移" minWidth={minWidth}>
            <WideHead columns={columns}>
              <span role="columnheader" className={stickyCell({ background: "surface-2" })}>
                科目
              </span>
              {view.labels.map((label) => (
                <span key={label} role="columnheader" className="text-right">
                  {label}
                </span>
              ))}
            </WideHead>
            {rows}
          </WideTable>
        </>
      )}
    </ReportsFrame>
  );
}
