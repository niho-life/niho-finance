import { loadCompanyFeatures } from "@/lib/data";
import { MoreMenu } from "@/components/ui/more-menu";
import {
  getManualOpenTrade,
  documentCsvExample,
  listRecurringInvoices,
  listSales,
  receiptAmount,
  listSaleReceiptCandidates,
  tradeOrigin,
  loadCurrentFiscalYear,
  todayInJapan,
} from "@niho-finance/db";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { db } from "@/lib/data";
import { entryNo, formatDate, formatYenDisplay } from "@/lib/format";
import {
  LEGACY_INVOICE_STATES,
  parseSalesQuery,
  salesHref,
  salesQueueUsesPeriod,
  salesPeriod,
  salesQuery,
  SALES_PERIODS,
  SALES_QUEUES,
  SALES_TYPES,
  type SalesQuery,
} from "@/lib/sales-query";
import { detailHref, newInvoiceHref } from "../invoices/_components/list-query";
import { features as appFeatures } from "@/features";
import { DocumentCsvImport } from "./csv/import-sheet";
import { newSaleReceiptHref, newStandaloneReceiptHref } from "./receipt-links";
import { ReceiptPicker } from "./receipt-picker";
import { RecurringSalesRows } from "./recurring-sales-rows";
import { SalesRows } from "./sales-rows";

export const metadata: Metadata = { title: "売上・請求" };

const INPUT = "h-9 min-w-0 rounded-lg border border-border bg-surface px-2.5 text-sm";

function SalesFilters({ query }: { query: SalesQuery }) {
  return (
    <form
      key={salesQuery(query)}
      action="/sales"
      role="search"
      className="mb-3 grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:flex sm:flex-wrap"
    >
      <input type="hidden" name="type" value={query.type} />
      <input type="hidden" name="queue" value={query.queue} />
      {query.status ? <input type="hidden" name="status" value={query.status} /> : null}
      {query.partner ? <input type="hidden" name="partner" value={query.partner} /> : null}
      <input
        className={`${INPUT} col-span-full sm:w-56`}
        type="search"
        name="q"
        aria-label="取引先・番号・件名"
        placeholder="取引先・番号・件名"
        defaultValue={query.q ?? ""}
        maxLength={100}
      />
      {salesQueueUsesPeriod(query.queue) ? (
        <select className={INPUT} aria-label="期間" name="period" defaultValue={query.period}>
          {SALES_PERIODS.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      ) : null}
      <Button type="submit" size="sm">
        絞り込む
      </Button>
      {query.status || query.partner ? (
        <div className="col-span-full flex items-center gap-2 text-sm sm:basis-full">
          <span className="text-muted">
            {query.status ? LEGACY_INVOICE_STATES[query.status] : "取引先で絞り込み"}
          </span>
          <Link
            href={salesHref({ ...query, status: undefined, partner: null, page: 1 })}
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
  const params = await searchParams;
  const query = parseSalesQuery(params);
  if (params.type === "all") redirect(salesHref(query));
  const { type, queue, period, q, partner } = query;
  const { books } = await loadCompanyFeatures();
  const DepositList = appFeatures.find((feature) => feature.DepositList)?.DepositList;
  const prisma = await db();
  const today = todayInJapan();
  const fiscal = await loadCurrentFiscalYear(prisma, today);
  const dates = salesQueueUsesPeriod(queue) ? salesPeriod(period, today, fiscal) : {};
  const [documents, recurring, registered, receiptCandidates, saleReceiptCandidates] =
    await Promise.all([
      type !== "recurring" && queue !== "active" && queue !== "paused"
        ? listSales(prisma, {
            books,
            ...dates,
            type,
            queue,
            q,
            partner,
            legacyStatus: query.status,
            page: query.page,
            today,
          })
        : null,
      type === "recurring" ? listRecurringInvoices(prisma, { today }) : null,
      books && query.registered
        ? getManualOpenTrade(prisma, query.registered).then((row) => (row?.voidedAt ? null : row))
        : null,
      type === "receipt"
        ? prisma.invoice.findMany({
            where: {
              docType: "invoice",
              status: "paid",
              total: { gt: 0n },
              OR: [{ advance: true }, { journalEntry: { is: { status: "posted" } } }],
              receipts: { none: { voidedAt: null } },
            },
            select: {
              id: true,
              number: true,
              title: true,
              total: true,
              payments: true,
              partner: { select: { name: true } },
            },
            orderBy: [{ issueDate: "desc" }, { id: "desc" }],
          })
        : [],
      books && type === "receipt" ? listSaleReceiptCandidates(prisma, today) : [],
    ]);
  const matchingRecurring = (recurring?.rows ?? []).filter((row) => {
    if (partner && row.partnerId !== partner) return false;
    if (
      q &&
      ![row.name, row.title, row.partnerName].some((part) =>
        part?.toLowerCase().includes(q.toLowerCase()),
      )
    ) {
      return false;
    }
    const date = row.nextDate ?? row.startDate;
    return (!dates.from || date >= dates.from) && (!dates.to || date <= dates.to);
  });
  const recurringCounts = {
    active: matchingRecurring.filter(({ isActive }) => isActive).length,
    paused: matchingRecurring.filter(({ isActive }) => !isActive).length,
    all: matchingRecurring.length,
  };
  const scheduledRows = matchingRecurring.filter(
    (row) => queue === "all" || row.isActive === (queue === "active"),
  );
  const recurringPageCount = Math.max(1, Math.ceil(scheduledRows.length / 50));
  const page = query.tab
    ? query.page
    : (documents?.page ?? Math.min(query.page, recurringPageCount));
  const list = salesQuery({ ...query, page });
  const label = SALES_TYPES.find(([key]) => key === type)?.[1] ?? "書類";
  const hasRows = Boolean(documents?.rows.length || scheduledRows.length);
  const counts: Partial<Record<SalesQuery["queue"], number>> = documents?.counts ?? recurringCounts;
  const otherQueues = SALES_QUEUES[type].filter(([key]) => key !== queue && (counts[key] ?? 0) > 0);
  const queueName = SALES_QUEUES[type].find(([key]) => key === queue)?.[1];
  const narrow =
    q ||
    partner ||
    query.status ||
    (salesQueueUsesPeriod(queue) && period === "month") ||
    (salesQueueUsesPeriod(queue) && period === "previous");

  return (
    <>
      <PageHeader
        title="売上・請求"
        meta={books && fiscal ? `第 ${fiscal.no} 期` : undefined}
        actions={
          <>
            <MoreMenu>
              {type !== "recurring" && type !== "receipt" && type !== "advance" ? (
                <DocumentCsvImport type={type} template={documentCsvExample} />
              ) : null}
              {type !== "recurring" ? (
                <ButtonLink
                  href={salesHref({ type, queue: "all", status: "void", period: "all" })}
                  size="sm"
                  variant="ghost"
                >
                  無効の書類
                </ButtonLink>
              ) : null}
              <ButtonLink href="/invoices/settings" size="sm" variant="ghost">
                書類の設定
              </ButtonLink>
            </MoreMenu>
            {type === "receipt" ? (
              <>
                <ReceiptPicker
                  invoices={receiptCandidates
                    .filter((row) => receiptAmount(row) > 0n)
                    .map(({ id, number, title, partner }) => ({
                      href: `${detailHref(id, list)}${list ? "&" : "?"}receipt=create#invoice-receipt`,
                      number,
                      title,
                      partner: partner.name,
                    }))}
                  sales={saleReceiptCandidates.map((sale) => ({
                    href: newSaleReceiptHref(sale.id, list),
                    number: entryNo(sale.no),
                    title: sale.description,
                    partner: sale.recipientName ?? "取引先なし",
                    payment: `${formatDate(sale.receivedOn)} · ${formatYenDisplay(sale.amount)}`,
                  }))}
                />
                <ButtonLink href={newStandaloneReceiptHref(list)} variant="primary" size="sm">
                  領収書を作る
                </ButtonLink>
              </>
            ) : (
              <ButtonLink
                href={
                  type === "recurring"
                    ? `/invoices/recurring/new?list=${encodeURIComponent(list)}`
                    : newInvoiceHref({ type, list })
                }
                variant="primary"
                size="sm"
              >
                {type === "advance" ? "前受金の請求書" : label}を作る
              </ButtonLink>
            )}
          </>
        }
      />
      <nav aria-label="書類の種類" className="mb-4 flex flex-wrap border-b border-border">
        {SALES_TYPES.map(([key, name]) => (
          <Link
            key={key}
            href={salesHref({ type: key, period, q })}
            aria-current={type === key ? "page" : undefined}
            className="-mb-px border-b-2 border-transparent px-2 py-2 text-sm font-bold text-muted hover:text-text sm:px-4 aria-[current=page]:border-primary aria-[current=page]:text-primary-ink"
          >
            {name}
          </Link>
        ))}
      </nav>
      {books && registered?.direction === "receivable" ? (
        <p role="status" className="mb-3 text-sm">
          入金予定を記録しました{" "}
          <Link
            className="font-bold underline"
            href={`/receivables/manual/${registered.id}?list=${encodeURIComponent(list)}`}
          >
            {tradeOrigin(registered).title}
          </Link>
        </p>
      ) : null}
      {query.tab === "statements" ? (
        <>
          <PageHeader
            title="入金明細"
            back={{ href: salesHref({ type, queue, period, q, partner }), label: "入金待ち" }}
          />
          {DepositList ? <DepositList prisma={prisma} query={query} /> : null}
        </>
      ) : (
        <>
          <nav aria-label="書類の状態" className="mb-4 flex flex-wrap gap-1.5">
            {SALES_QUEUES[type].map(([key, name]) => (
              <Link
                key={key}
                href={salesHref({ type, queue: key, period, q, partner })}
                aria-current={key === queue && !query.status ? "page" : undefined}
                className="rounded-full border border-border px-3 py-1.5 text-sm font-bold hover:bg-surface-2 aria-[current=page]:bg-track"
              >
                {name} <span className="num ml-0.5 text-xs text-muted">{counts[key] ?? 0}</span>
              </Link>
            ))}
          </nav>
          <SalesFilters query={query} />
          {type === "advance" && (
            <p className="mb-3">
              残りの合計{" "}
              <strong className="num whitespace-nowrap">
                {formatYenDisplay(documents?.advanceRemaining ?? 0n)} 円
              </strong>
            </p>
          )}
          {type === "invoice" && (queue === "receivable" || queue === "overdue") ? (
            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <span>
                未入金の合計{" "}
                <strong className="num">
                  {formatYenDisplay(documents?.unpaidAmount ?? 0n)} 円
                </strong>
                {documents && documents.overdueAmount > 0n ? (
                  <>
                    （
                    <Link
                      className="font-bold underline"
                      href={salesHref({ type, queue: "overdue", period, q, partner })}
                    >
                      期日超過 {formatYenDisplay(documents.overdueAmount)} 円
                    </Link>
                    ）
                  </>
                ) : null}
              </span>
              {books ? (
                <ButtonLink href={salesHref({ ...query, tab: "statements", page: 1 })} size="sm">
                  入金明細を探す
                </ButtonLink>
              ) : null}
              {books ? (
                <Link
                  href="/reports/aging?side=receivable"
                  className="hit-target inline-block text-[13px] font-bold underline"
                >
                  取引先ごとの残高を見る
                </Link>
              ) : null}
              {books ? (
                <ButtonLink
                  href="/record?type=income&timing=later&from=sales"
                  size="sm"
                  variant="ghost"
                >
                  入金予定を記録
                </ButtonLink>
              ) : null}
            </div>
          ) : null}
          {recurring && recurring.dueCount > 0 ? (
            <p className="mb-3 text-sm">
              <Link
                className="font-bold underline"
                href={`/invoices/recurring/due?list=${encodeURIComponent(list)}`}
              >
                下書きの作成待ち {recurring.dueCount} 件
              </Link>
            </p>
          ) : null}
          {hasRows ? (
            <>
              {documents ? (
                <SalesRows rows={documents.rows} query={query} list={list} today={today} />
              ) : (
                <RecurringSalesRows
                  rows={scheduledRows.slice((page - 1) * 50, page * 50)}
                  list={list}
                />
              )}
              <Pagination
                total={documents?.total ?? scheduledRows.length}
                page={page}
                pageCount={documents?.pageCount ?? recurringPageCount}
                href={(next) => salesHref({ ...query, page: next })}
              />
            </>
          ) : (
            <EmptyState
              title={
                narrow
                  ? "条件に合う書類がありません"
                  : `${otherQueues.length && queueName ? queueName + "の" : ""}${label}がありません`
              }
              action={
                !narrow && otherQueues.length ? (
                  <div className="flex flex-wrap gap-2">
                    {otherQueues.map(([key, name]) => (
                      <ButtonLink
                        key={key}
                        size="sm"
                        href={salesHref({ type, queue: key, period, q, partner })}
                      >
                        {name} {counts[key]}
                      </ButtonLink>
                    ))}
                  </div>
                ) : !narrow && type !== "receipt" ? (
                  <ButtonLink
                    href={
                      type === "recurring"
                        ? "/invoices/recurring/new"
                        : newInvoiceHref({ type, list })
                    }
                    size="sm"
                  >
                    {label}を作る
                  </ButtonLink>
                ) : narrow ? (
                  <ButtonLink
                    href={salesHref({
                      type,
                      queue,
                      ...(salesQueueUsesPeriod(queue) && { period: "all" }),
                    })}
                    size="sm"
                  >
                    絞り込みを外す
                  </ButtonLink>
                ) : null
              }
            />
          )}
        </>
      )}
    </>
  );
}
