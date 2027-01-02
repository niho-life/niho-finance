import Link from "next/link";
import type { DealProfitList } from "@niho-finance/db";
import { formatAmountDisplay as yen, formatDate } from "@/lib/format";
import { Button, buttonClass, ButtonLink } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import { Table, TableRow, TableHead } from "@/components/ui/table";
import { CustomerHeader } from "../header";
import { HandlerField } from "../fields";
import { customerUrl, pageNumber } from "../view";
import type { Context } from "../data";

import { rate, TaxLabel } from "./numbers";
type Row = DealProfitList["deals"][number];
function totals(rows: Row[]) {
  const sum = (key: "sales" | "cost" | "gross") => rows.reduce((n, d) => n + d[key], 0n);
  const optional = (key: "order" | "outstanding" | "forecast") => {
    const known = rows.filter((d) => d[key] !== null);
    return known.length ? known.reduce((n, d) => n + d[key]!, 0n) : null;
  };
  return {
    sales: sum("sales"),
    cost: sum("cost"),
    gross: sum("gross"),
    order: optional("order"),
    outstanding: optional("outstanding"),
    forecast: optional("forecast"),
  };
}
export function ProfitList({
  context,
  canAttach = true,
  result,
  filter,
  page,
}: {
  canAttach?: boolean;
  context: Context;
  result: DealProfitList;
  filter: Record<"status" | "assigneeId" | "q" | "from" | "to", string>;
  page?: string | undefined;
}) {
  const { deals } = result;
  const pages = Math.max(1, Math.ceil(deals.length / 50));
  const current = Math.min(pageNumber(page), pages);
  const visible = deals.slice((current - 1) * 50, current * 50);
  const period = !!(filter.from || filter.to);
  const columns =
    "minmax(0,1.6fr) minmax(0,0.8fr) 5.75rem repeat(" + (period ? 5 : 7) + ",minmax(0,1fr))";
  const labels = [
    "案件",
    "担当",
    "納期",
    "受注額",
    "売上",
    "原価",
    "粗利",
    "粗利率",
    ...(period ? [] : ["受注残", "見込みの粗利"]),
  ];
  function cells(d: ReturnType<typeof totals>, row?: Row) {
    const late = row && !row.completed && row.due && row.due < context.today;
    const negative = d.forecast !== null && d.forecast < 0n;
    const unpriced = (row ? [row] : deals).filter((item) => item.labour?.missing).length;
    function amount(key: "order" | "outstanding" | "forecast") {
      if (row) return yen(d[key]);
      const unknown = deals.filter((item) => item.ordered && item[key] === null).length;
      return (
        <>
          {yen(d[key])}
          {unknown > 0 && d[key] !== null && (
            <span className="block text-muted">未定 {unknown} 件</span>
          )}
        </>
      );
    }
    return [
      row ? (
        <Link
          className="block min-h-11 font-bold text-primary-ink"
          href={context.profit!.prefix + row.id}
        >
          {row.title}
          <span className="block text-sm font-normal text-muted">{row.customer.name}</span>
        </Link>
      ) : (
        "合計"
      ),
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
      yen(d.sales),
      <>
        {yen(d.cost)}
        {unpriced > 0 && (
          <span className="block text-sm text-muted">
            {row ? "時間単価がありません" : "時間単価なし " + unpriced + " 件"}
          </span>
        )}
      </>,
      yen(d.gross),
      rate(d.gross, d.sales),
      ...(period
        ? []
        : [
            amount("outstanding"),
            <span className={negative ? "text-danger" : ""}>
              {amount("forecast")}
              {negative && <span className="block">赤字見込み</span>}
            </span>,
          ]),
    ];
  }
  const rows = [
    { row: undefined, values: cells(totals(deals)) },
    ...visible.map((row) => ({ row, values: cells(row, row) })),
  ];
  return (
    <>
      <CustomerHeader
        current="profit"
        context={context}
        actions={
          <>
            {canAttach && (
              <ButtonLink href="/customers/profit/unassigned">案件なしの記録</ButtonLink>
            )}
            <a className={buttonClass()} href={customerUrl("/customers/profit/export", filter)}>
              CSV を書き出す
            </a>
          </>
        }
      />
      <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
        <FormField label="状況" htmlFor="status">
          <Select id="status" name="status" defaultValue={filter.status}>
            <option value="open">進行中</option>
            <option value="completed">完了</option>
            <option value="all">すべて</option>
          </Select>
        </FormField>
        <HandlerField context={context} filter={filter.assigneeId} />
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
            <span key={label} className={i >= 3 ? "text-right" : ""}>
              {label}
            </span>
          ))}
        </TableHead>
        {rows.map(({ row, values }) => (
          <TableRow key={row?.id ?? "total"} columns={columns} className="min-h-11">
            {values.map((value, i) => (
              <span key={labels[i]} className={i >= 3 ? "num text-right" : ""}>
                {value}
              </span>
            ))}
          </TableRow>
        ))}
      </Table>
      <div className="grid gap-3 md:grid-cols-2 min-[1280px]:hidden">
        {rows.map(({ row, values }) => (
          <article className="rounded-card border border-border p-3" key={row?.id ?? "total"}>
            {values[0]}
            <dl className="grid grid-cols-2 gap-2">
              {[6, 3, 2, 1, 4, 5, 7, 8, 9]
                .filter((i) => values[i] !== undefined && values[i] !== "")
                .map((i) => (
                  <div key={i}>
                    <dt className="text-sm text-muted">{labels[i]}</dt>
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
        href={(page) => customerUrl("/customers/profit", { ...filter, page })}
      />
    </>
  );
}
