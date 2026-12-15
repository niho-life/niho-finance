import {
  getManualOpenTrade,
  listRecurringInvoices,
  listSales,
  loadCurrentFiscalYear,
  todayInJapan,
} from "@niho-finance/db";
import type { Metadata } from "next";
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { db } from "@/lib/data";
import { formatYenDisplay } from "@/lib/format";
import { CreateInvoiceMenu } from "../invoices/_components/create-invoice-menu";
import { DepositList } from "../receivables/deposit-list";
import {
  LEGACY_INVOICE_STATES,
  parseSalesQuery,
  salesHref,
  salesPeriod,
  salesQuery,
  SALES_PERIODS,
  SALES_QUEUES,
  SALES_TYPES,
  type SalesQuery,
} from "@/lib/sales-query";
import { SalesRows } from "./sales-rows";

export const metadata: Metadata = { title: "売上・請求" };

const INPUT = "h-9 min-w-0 rounded-lg border border-border bg-surface px-2.5 text-sm text-text";

function SalesFilters({ query, list }: { query: SalesQuery; list: string }) {
  return (
    <form
      key={list}
      action="/sales"
      role="search"
      className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap"
    >
      <input type="hidden" name="queue" value={query.queue} />
      {query.status ? <input type="hidden" name="status" value={query.status} /> : null}
      {query.partner ? <input type="hidden" name="partner" value={query.partner} /> : null}
      <select className={INPUT} aria-label="書類の種別" name="type" defaultValue={query.type}>
        {SALES_TYPES.map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
      <input
        className={`${INPUT} order-3 sm:order-none sm:w-56`}
        type="search"
        name="q"
        aria-label="取引先・番号・件名"
        placeholder="取引先・番号・件名"
        defaultValue={query.q ?? ""}
        maxLength={100}
      />
      <select className={INPUT} aria-label="発行期間" name="period" defaultValue={query.period}>
        {SALES_PERIODS.map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
      <Button type="submit" size="sm" className="order-4 sm:order-none">
        絞り込む
      </Button>
      {query.status || query.partner ? (
        <div className="col-span-2 flex items-center gap-2 text-sm sm:basis-full">
          <span className="text-muted">
            {query.status ? LEGACY_INVOICE_STATES[query.status] : "取引先で絞り込み"}
          </span>
          <Link
            href={salesHref({
              queue: query.queue,
              period: query.period,
              type: query.type,
              q: query.q,
            })}
            className="font-bold underline underline-offset-4"
          >
            絞り込みを外す
          </Link>
        </div>
      ) : null}
    </form>
  );
}

export default async function SalesPage({ searchParams }: PageProps<"/sales">) {
  const query = parseSalesQuery(await searchParams);
  const prisma = await db();
  const today = todayInJapan();
  const fiscal = await loadCurrentFiscalYear(prisma, today);
  const [result, recurring, registered] = await Promise.all([
    listSales(prisma, {
      ...salesPeriod(query.period, today, fiscal),
      type: query.type,
      queue: query.queue,
      q: query.q,
      partner: query.partner,
      ...(query.status ? { legacyStatus: query.status } : {}),
      page: query.page,
      today,
    }),
    listRecurringInvoices(prisma, { today }),
    query.registered ? getManualOpenTrade(prisma, query.registered) : null,
  ]);
  const list = salesQuery({ ...query, page: query.tab ? query.page : result.page });
  const clear = salesHref({ queue: query.queue, period: "all" });
  const narrowed =
    query.type !== "all" || query.q || query.partner || query.status || query.period !== "all";
  return (
    <>
      <PageHeader
        title="売上・請求"
        meta={fiscal ? `第 ${fiscal.no} 期` : undefined}
        actions={
          <>
            <ButtonLink href="/invoices/settings" variant="ghost" size="sm">
              書類の設定
            </ButtonLink>
            <CreateInvoiceMenu list={list} />
          </>
        }
      />
      <div className="grid min-w-0 gap-4 xl:grid-cols-[180px_minmax(0,1fr)] xl:gap-6">
        <aside className="min-w-0 xl:sticky xl:top-[72px] xl:self-start">
          <p className="mb-2 px-3 py-1 text-sm text-muted">
            入金待ちの合計
            <strong className="num ml-2 text-lg font-extrabold whitespace-nowrap text-text lg:ml-0 lg:block">
              {formatYenDisplay(result.outstanding)} 円
            </strong>
          </p>
          <nav
            aria-label="売上・請求の状態"
            className="grid grid-cols-2 gap-1 sm:grid-cols-3 xl:flex xl:flex-col"
          >
            {SALES_QUEUES.map(([key, label]) => {
              const active = key === query.queue;
              return (
                <Link
                  key={key}
                  href={salesHref({
                    queue: key,
                    period: query.period,
                    type: query.type,
                    q: query.q,
                    partner: query.partner,
                    ...(key === "all" && query.status ? { status: query.status } : {}),
                  })}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-w-0 items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-bold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${active ? "bg-track text-text" : "text-muted hover:bg-surface-2"}`}
                >
                  {label}
                  <span
                    className={`num text-xs ${key === "overdue" && result.counts.overdue ? "text-warn" : ""}`}
                  >
                    {result.counts[key]}
                  </span>
                </Link>
              );
            })}
            <Link
              href="/invoices/recurring"
              className="flex min-w-0 items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-bold text-muted hover:bg-surface-2"
            >
              定期請求 <span className="num text-xs">{recurring.activeCount}</span>
            </Link>
          </nav>
        </aside>
        <div className="min-w-0">
          {registered?.direction === "receivable" ? (
            <p role="status" className="mb-3 rounded-lg bg-surface-2 p-2.5 text-sm">
              売掛を登録しました。{" "}
              <Link
                className="font-bold underline underline-offset-4"
                href={`/receivables/manual/${registered.id}?list=${encodeURIComponent(list)}`}
              >
                {registered.journalEntry.description}
              </Link>
            </p>
          ) : null}
          {query.tab === "statements" ? (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold">入金明細</h2>
                <ButtonLink
                  href={salesHref({
                    queue: "receivable",
                    type: query.type,
                    period: query.period,
                    q: query.q,
                  })}
                  size="sm"
                >
                  入金待ちに戻る
                </ButtonLink>
              </div>
              <DepositList prisma={prisma} query={query} />
            </>
          ) : (
            <>
              <SalesFilters query={query} list={list} />
              {query.queue === "receivable" ? (
                <div className="mb-3 flex flex-wrap gap-2">
                  <ButtonLink href={salesHref({ ...query, tab: "statements", page: 1 })} size="sm">
                    入金明細を探す
                  </ButtonLink>
                  <ButtonLink href="/record?type=income" size="sm" variant="ghost">
                    売掛を記録
                  </ButtonLink>
                </div>
              ) : null}
              {result.rows.length > 0 ? (
                <>
                  <SalesRows rows={result.rows} query={query} list={list} today={today} />
                  <Pagination
                    total={result.total}
                    page={result.page}
                    pageCount={result.pageCount}
                    href={(page) => salesHref({ ...query, page })}
                  />
                </>
              ) : (
                <EmptyState
                  title={narrowed ? "条件に合う書類がありません" : "対象の書類がありません"}
                  action={
                    narrowed ? (
                      <ButtonLink href={clear} size="sm">
                        絞り込みを外す
                      </ButtonLink>
                    ) : (
                      <CreateInvoiceMenu list={list} />
                    )
                  }
                />
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
