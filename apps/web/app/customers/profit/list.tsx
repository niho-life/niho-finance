import Link from "next/link";
import {
  listDealProfit,
  listDealCustomers,
  listDealStages,
  type DealProfitList,
} from "@niho-finance/db";
import { formatAmountDisplay as yen, formatDate } from "@/lib/format";
import { Button, buttonClass, ButtonLink } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import { Table, TableRow, TableHead } from "@/components/ui/table";
import { CustomerHeader } from "../header";
import { HandlerField } from "../fields";
import { customerUrl, pageNumber } from "../view";
import type { Context } from "../data";

import { MoreMenu } from "@/components/ui/more-menu";
import { requirePageRole } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import { DealEditor } from "../deal-editor";
import { ViewSwitch } from "../deals/view-switch";
import type { ReactNode } from "react";
import { profitFilter } from "./filter";
import { rate, TaxLabel } from "./numbers";
type Row = DealProfitList["deals"][number];
function totals(rows: Row[]) {
  const sum = (key: "sales" | "gross") => rows.reduce((n, d) => n + d[key], 0n);
  const optional = (key: "order" | "forecast") => {
    const known = rows.filter((d) => d[key] !== null);
    return known.length ? known.reduce((n, d) => n + d[key]!, 0n) : null;
  };
  const forecast = optional("forecast");
  return {
    sales: sum("sales"),
    gross: sum("gross"),
    order: optional("order"),
    forecast,
    forecastSales:
      forecast === null ? null : rows.reduce((n, d) => n + (d.forecastSales ?? 0n), 0n),
  };
}
export function StatusLinks({
  shows,
  show,
  counts,
  href,
}: {
  shows: Record<string, string>;
  show: string;
  counts: Record<string, number>;
  href: (show: string) => string;
}) {
  return (
    <nav aria-label="状況" className="flex flex-wrap gap-1 self-start min-[1280px]:grid">
      {Object.entries(shows).map(([key, label]) => (
        <Link
          key={key}
          aria-current={key === show ? "page" : undefined}
          className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 text-sm font-bold aria-[current=page]:bg-primary-soft aria-[current=page]:text-primary-ink"
          href={href(key)}
        >
          {label}
          <span className="num">{counts[key]}</span>
        </Link>
      ))}
    </nav>
  );
}
const shows = {
  active: "進行中",
  before: "受注前",
  completed: "完了",
  mine: "自分の担当",
  all: "すべて",
} as const;

export async function DealList({ query }: { query: Record<string, string | undefined> }) {
  await requirePageRole("dealProfit");
  const { customerData } = await import("../data");
  const { context, prisma } = await customerData();
  const filter = profitFilter(query);
  const [stages, customers, result, { invoicing, books, payables }] = await Promise.all([
    listDealStages(prisma),
    listDealCustomers(prisma),
    listDealProfit(prisma, { ...filter, userId: context.userId }),
    loadCompanyFeatures(),
  ]);
  const actions = <DealEditor context={context} stages={stages} customers={customers} />;
  return (
    <ProfitList
      context={context}
      result={result}
      filter={filter}
      page={query.page}
      actions={actions}
      canAttach={invoicing || books || payables}
    />
  );
}
export function ProfitList({
  context,
  canAttach = true,
  result,
  filter,
  page,
  actions,
}: {
  canAttach?: boolean;
  context: Context;
  result: DealProfitList;
  filter: ReturnType<typeof profitFilter>;
  actions?: ReactNode;
  page?: string | undefined;
}) {
  const { deals } = result;
  const pages = Math.max(1, Math.ceil(deals.length / 50));
  const current = Math.min(pageNumber(page), pages);
  const visible = deals.slice((current - 1) * 50, current * 50);
  const period = !!(filter.from || filter.to);
  const columns =
    "minmax(200px,2fr) minmax(0,1fr) minmax(0,1fr) 6rem repeat(" +
    (period ? 3 : 4) +
    ",minmax(0,1.2fr))";
  const labels = [
    "案件",
    "フェーズ",
    "担当",
    "納期",
    "受注額",
    "売上",
    ...(period ? [] : ["粗利（見込み）"]),
    "粗利（実績）",
  ];
  function cells(d: ReturnType<typeof totals>, row?: Row) {
    const late = row && !row.completed && row.due && row.due < context.today;
    const negative = d.forecast !== null && d.forecast < 0n;
    const unpriced = (row ? [row] : deals).filter((item) => item.labour?.missing).length;
    function amount(key: "order" | "forecast") {
      if (row) return d[key] === 0n ? "" : yen(d[key]);
      const unknown = deals.filter((item) => item.ordered && item[key] === null).length;
      return (
        <>
          {d[key] === 0n ? "" : yen(d[key])}
          {unknown > 0 && d[key] !== null && (
            <span className="block text-muted">未定 {unknown} 件</span>
          )}
        </>
      );
    }
    return [
      row ? (
        <Link
          className="block min-h-11 font-bold text-primary-ink after:absolute after:inset-0 after:content-['']"
          href={context.profit!.prefix + row.id}
        >
          {row.title}
          <span className="block text-sm font-normal text-muted">{row.customer.name}</span>
        </Link>
      ) : (
        "合計"
      ),
      row?.stage ?? "",
      row?.assignee ?? "",
      row ? (
        <span className={"whitespace-nowrap " + (late ? "text-danger" : "")}>
          {formatDate(row.due)}
          {late && <span className="block">納期超過</span>}
        </span>
      ) : (
        ""
      ),
      !row || d.order !== null ? amount("order") : row.ordered ? "金額未定" : "未受注",
      d.sales === 0n ? "" : yen(d.sales),
      ...(period
        ? []
        : [
            <span className={negative ? "text-danger" : ""}>
              {amount("forecast")}
              {d.forecast !== null && d.forecastSales !== null && (
                <span className="block text-muted">{rate(d.forecast, d.forecastSales)}</span>
              )}
              {negative && <span className="block">赤字見込み</span>}
            </span>,
          ]),
      <>
        {d.gross === 0n ? "" : yen(d.gross)}
        <span className="block text-muted">{rate(d.gross, d.sales)}</span>
        {unpriced > 0 && (
          <span className="block text-sm text-muted">
            {row ? "時間単価がありません" : "時間単価なし " + unpriced + " 件"}
          </span>
        )}
      </>,
    ];
  }
  const rows = [
    { row: undefined, values: cells(totals(deals)) },
    ...visible.map((row) => ({ row, values: cells(row, row) })),
  ];
  return (
    <>
      <CustomerHeader
        current="deals"
        context={context}
        actions={
          <>
            {actions}
            <MoreMenu>
              {canAttach && (
                <ButtonLink href="/customers/profit/unassigned">案件なしの記録</ButtonLink>
              )}
              <a
                className={buttonClass() + " min-h-11"}
                href={customerUrl("/customers/profit/export", filter)}
              >
                CSV を書き出す
              </a>
            </MoreMenu>
          </>
        }
      />
      <div className="mb-4">
        <ViewSwitch view="list" assigneeId={filter.assigneeId} />
      </div>
      <div className="grid min-w-0 gap-4 min-[1280px]:grid-cols-[9rem_minmax(0,1fr)]">
        <StatusLinks
          shows={shows}
          show={filter.show}
          counts={result.counts}
          href={(show) =>
            customerUrl("/customers/deals", {
              ...filter,
              view: "list",
              show,
              assigneeId: show === "mine" ? "" : filter.assigneeId,
            })
          }
        />

        <div className="min-w-0">
          <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
            <input type="hidden" name="view" value="list" />
            <input type="hidden" name="show" value={filter.show} />
            {filter.show !== "mine" && (
              <HandlerField context={context} filter={filter.assigneeId} />
            )}
            <FormField label="件名・顧客名" htmlFor="q">
              <Input id="q" name="q" defaultValue={filter.q} />
            </FormField>
            <FormField label="開始月" htmlFor="from">
              <Input
                id="from"
                type="month"
                name="from"
                defaultValue={filter.from}
                max={filter.to || undefined}
              />
            </FormField>
            <FormField label="終了月" htmlFor="to">
              <Input
                id="to"
                type="month"
                name="to"
                defaultValue={filter.to}
                min={filter.from || undefined}
              />
            </FormField>
            <Button type="submit" className="min-h-11">
              絞り込む
            </Button>
          </form>
          <TaxLabel result={result} />
          <Table label="案件の粗利（円）" className="mt-2 hidden min-[1280px]:block">
            <TableHead columns={columns}>
              {labels.map((label, i) => (
                <span
                  key={label}
                  className={i >= 4 ? "text-right whitespace-nowrap" : "whitespace-nowrap"}
                >
                  {label}
                </span>
              ))}
            </TableHead>
            {rows.map(({ row, values }) => (
              <TableRow
                key={row?.id ?? "total"}
                columns={columns}
                className="min-h-11 relative hover:bg-surface-2"
              >
                {values.map((value, i) => (
                  <span
                    key={labels[i]}
                    className={
                      i >= 4
                        ? "num text-right min-w-0 [overflow-wrap:anywhere]"
                        : "min-w-0 [overflow-wrap:anywhere]"
                    }
                  >
                    {value}
                  </span>
                ))}
              </TableRow>
            ))}
          </Table>
          <div className="grid gap-3 md:grid-cols-2 min-[1280px]:hidden">
            {rows.map(({ row, values }) => (
              <article
                className="rounded-card border border-border p-3 relative min-w-0"
                key={row?.id ?? "total"}
              >
                {values[0]}
                <dl className="grid grid-cols-2 gap-2">
                  {[7, 6, 4, 3, 5, 1, 2]
                    .filter((i) => values[i] !== undefined && values[i] !== "")
                    .map((i) => (
                      <div key={i} className="min-w-0 [overflow-wrap:anywhere]">
                        <dt className="text-sm text-muted whitespace-nowrap">{labels[i]}</dt>
                        <dd className="num">{values[i]}</dd>
                      </div>
                    ))}
                </dl>
              </article>
            ))}
          </div>
          {!deals.length && <p>該当する案件がありません</p>}
          <Pagination
            page={current}
            pageCount={pages}
            total={deals.length}
            href={(page) => customerUrl("/customers/deals", { ...filter, view: "list", page })}
          />
        </div>
      </div>
    </>
  );
}
