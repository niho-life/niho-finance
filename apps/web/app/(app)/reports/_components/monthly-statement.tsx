import {
  partnerFilterLabel,
  tagFilterLabel,
  type MonthlyRow,
  type ReportPeriod,
  type ReportSource,
} from "@niho-finance/reports";
import Link from "next/link";
import type { ReactNode } from "react";
import { Td } from "@/components/ui/table";
import { formatAmountDisplay, formatMonth } from "@/lib/format";
import { DisclosureRows } from "./disclosure-rows";
import { FilterChips } from "./filter-chips";
import { NoEntries } from "./empty";
import { SectionHeading } from "./notices";
import { ReportsFrame } from "./reports-frame";
import { stickyCell, WideGroupRow, WideHead, wideGrid, WideRow, WideTable } from "./wide-table";
import { segmentName } from "../_lib/format";
import {
  buildMonthlyView,
  MONTHLY_COMPARISON_LABELS,
  type MonthlyView,
} from "../_lib/monthly-view";
import { reportHref, type ReportParams } from "../_lib/query";
import type { StatementTab } from "../_lib/tabs";
import { ReportSwitch } from "./report-switch";
import { StatementDisplaySwitch } from "./statement-display-switch";

function monthlyLedgerHref(view: MonthlyView, account: string, index?: number) {
  const { period, columns } = view.report;
  const column = index === undefined ? undefined : columns[index];
  return reportHref(
    "ledger",
    {
      ...period,
      preset: "custom",
      from: column?.from ?? columns[0]?.from ?? period.from,
      to: column?.to ?? columns.at(-1)?.to ?? period.to,
      segmentId: view.statement === "balance-sheet" ? null : period.segmentId,
    },
    { account, adjustments: "include" },
  );
}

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
    const amount = formatAmountDisplay(value);
    const column = view.report.columns[i];
    const label = column ? formatMonth(column.from) : "合計";
    const compared = view.comparisonValue(row, i);
    return (
      <Td
        key={i}
        align="right"
        className={`${i === row.value.length - 1 ? "font-bold" : ""} ${className}`}
      >
        {row.kind === "account" && row.accountId && value !== 0n ? (
          <Link
            href={monthlyLedgerHref(view, row.accountId, i)}
            aria-label={`${row.label} ${label} ${amount}`}
            className="hit-target underline-offset-4 hover:underline focus-visible:underline"
            prefetch={false}
          >
            {amount}
          </Link>
        ) : (
          amount
        )}
        {view.comparisonLabel ? (
          <span className="relative block text-[11px] leading-tight font-normal text-muted">
            <span className="sr-only">前年同月との{view.comparisonLabel} </span>
            {typeof compared === "bigint"
              ? `${compared > 0n ? "+" : ""}${formatAmountDisplay(compared)}`
              : (compared ?? "—")}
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
export function MonthlyStatement({
  tab,
  source,
  period,
  params,
}: {
  tab: StatementTab;
  source: ReportSource;
  period: ReportPeriod;
  params: ReportParams;
}) {
  const view = buildMonthlyView(source, period, { ...params, monthlyStatement: tab });
  const { report } = view;
  const formParams = {
    display: "monthly",
    compare: view.comparison === "none" ? "none" : "prior",
    detail: view.comparison,
    partner: params.partner,
    tag: params.tag,
    adjustments: params.adjustments,
    unit: params.statementUnit,
  };
  const unsupported = [
    { key: "partner", filter: params.partner ? partnerFilterLabel(source, params.partner) : null },
    { key: "tag", filter: params.tag ? tagFilterLabel(source, params.tag) : null },
    {
      key: "adjustments",
      filter:
        params.adjustments && params.adjustments !== "include"
          ? {
              name: "決算整理",
              value: params.adjustments,
              label: params.adjustments === "exclude" ? "除く" : "だけ",
            }
          : null,
    },
    {
      key: "unit",
      filter:
        params.statementUnit === "thousand"
          ? { name: "表示単位", value: "thousand", label: "千円" }
          : null,
    },
  ].flatMap(({ key, filter }) =>
    filter
      ? [
          {
            filter: { ...filter, label: `${filter.label}（月ごとでは使えません）` },
            removeHref: reportHref(tab, report.period, { ...formParams, [key]: null }),
          },
        ]
      : [],
  );
  const isBalanceSheet = tab === "balance-sheet";
  const count = view.labels.length;
  const columns = `minmax(10rem,1.4fr) repeat(${count}, minmax(6.25rem,1fr))`;
  const minWidth = 160 + count * 100 + count * 12 + 28;

  const rows: ReactNode[] = [];
  const accountRow = (row: MonthlyRow) => (
    <WideRow key={row.key} columns={columns}>
      <span role="rowheader" className={`min-w-0 ${stickyCell({ indent: 2 })}`}>
        {row.accountId ? (
          <Link
            href={monthlyLedgerHref(view, row.accountId)}
            className="hit-target block underline-offset-4 hover:underline"
            prefetch={false}
          >
            <span className="block truncate">{row.label}</span>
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
      tab={tab}
      source={source}
      period={report.period}
      segmentSwitch={!isBalanceSheet}
      linkParams={formParams}
      hidden={formParams}
      controls={
        <>
          {report.hasPriorYear ? (
            <ReportSwitch
              label="比較"
              showLabel
              choices={(["none", "prior"] as const).map((value) => ({
                label: value === "none" ? "なし" : "前年同月",
                href: reportHref(tab, report.period, {
                  ...formParams,
                  compare: value,
                  detail:
                    value !== "none" && view.comparison === "none" ? "difference" : view.comparison,
                }),
                current: formParams.compare === value,
              }))}
            />
          ) : null}
          {view.comparison !== "none" ? (
            <ReportSwitch
              label="比較の表示"
              choices={(["difference", "rate"] as const).map((detail) => ({
                label: MONTHLY_COMPARISON_LABELS[detail],
                href: reportHref(tab, report.period, { ...formParams, detail }),
                current: view.comparison === detail,
              }))}
            />
          ) : null}
          <StatementDisplaySwitch tab={tab} period={report.period} params={formParams} monthly />
        </>
      }
      exportParams={{
        display: formParams.display,
        compare: formParams.compare,
        detail: formParams.detail,
      }}
      exportable={!report.empty}
    >
      <SectionHeading
        id="monthly-statement"
        aside={[
          report.period.segmentId ? segmentName(source.segments, report.period.segmentId) : "全社",
          isBalanceSheet ? "月末残高（円）" : "期間損益（円）",
          view.comparisonLabel ? `前年同月との${view.comparisonLabel}` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      >
        {view.statementLabel}
      </SectionHeading>
      <FilterChips chips={unsupported} />
      {report.empty ? (
        <NoEntries />
      ) : (
        <>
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
