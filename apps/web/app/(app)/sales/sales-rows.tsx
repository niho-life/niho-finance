import type { SalesRow } from "@niho-finance/db";
import {
  daysBetween,
  INVOICE_DOC_TYPE_LABELS,
  INVOICE_STATUS_LABELS,
  type CalendarDate,
} from "@niho-finance/ledger";
import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { detailHref, newInvoiceHref } from "../invoices/_components/list-query";
import { salesHref, type SalesQuery } from "@/lib/sales-query";
import { SendSelection } from "./send/selection";

function documentHref(row: SalesRow, list: string): string {
  if (row.type === "manual")
    return `/receivables/manual/${row.id}?list=${encodeURIComponent(list)}`;
  if (row.type === "receipt") return `${detailHref(row.invoiceId, list)}#invoice-receipt`;
  return detailHref(row.id, list);
}

function nextAction(row: SalesRow, query: SalesQuery, list: string) {
  const detail = documentHref(row, list);
  if (row.queue === "draft") return { href: `${detail}#invoice-document`, label: "発行内容を確認" };
  if (row.queue === "unsent") {
    if (
      "mailAttemptStatus" in row &&
      (row.mailAttemptStatus === "uncertain" || row.mailAttemptStatus === "processing")
    ) {
      return { href: `${detail}#invoice-sending`, label: "送付結果を確認" };
    }
    return { href: `${detail}#invoice-sending`, label: "送付" };
  }
  if (row.queue === "overdue" && row.type !== "manual") {
    const params = new URLSearchParams({ list, remind: "1" });
    return { href: `/invoices/${row.id}?${params}#invoice-sending`, label: "催促" };
  }
  if (row.queue === "receivable" || row.queue === "overdue") {
    return {
      href: salesHref({
        ...query,
        queue: "receivable",
        tab: "statements",
        target: row.id,
        page: 1,
      }),
      label: "入金を確認",
    };
  }
  if (row.type === "quote" && row.sentAt && row.status === "sent" && !row.converted) {
    return { href: newInvoiceHref({ type: "invoice", from: row.id, list }), label: "請求書にする" };
  }
  return { href: detail, label: "詳細を開く" };
}

function statusLabel(row: SalesRow, today: CalendarDate): string {
  if (row.queue === "overdue" && row.dueDate)
    return `期日超過 ${daysBetween(row.dueDate, today)} 日`;
  if (row.queue === "unsent" && "mailAttemptStatus" in row) {
    if (row.mailAttemptStatus === "processing") return "送付処理中";
    if (row.mailAttemptStatus === "uncertain") return "結果確認中";
    return "送付待ち";
  }
  if (row.queue === "receivable" && row.type === "manual") return "入金待ち";
  return INVOICE_STATUS_LABELS[row.status];
}

function typeLabel(row: SalesRow): string {
  if (row.type === "receipt") return "領収書";
  if (row.type === "manual") return "手入力の売掛";
  return INVOICE_DOC_TYPE_LABELS[row.type];
}

const ROW_GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 md:grid-cols-[minmax(0,1fr)_94px_104px_120px_124px]";

export function SalesRows({
  rows,
  query,
  list,
  today,
}: {
  rows: SalesRow[];
  query: SalesQuery;
  list: string;
  today: CalendarDate;
}) {
  const selectable = query.queue === "unsent";
  const table = (
    <div className="rounded-card border border-border">
      <div
        aria-hidden="true"
        className={`${ROW_GRID} hidden rounded-t-card bg-surface-2 py-2 text-xs font-bold text-muted md:grid`}
      >
        <span>取引先・件名</span>
        <span>期日</span>
        <span className="text-right">金額（円）</span>
        <span>状態</span>
        <span className="text-right">次の操作</span>
      </div>
      <ul className="divide-y divide-border" aria-label="売上・請求の一覧">
        {rows.map((row) => {
          const detail = documentHref(row, list);
          const action = nextAction(row, query, list);
          const status = statusLabel(row, today);
          const statusClass = row.queue === "overdue" ? "font-bold text-warn" : "text-muted";
          const eligible =
            "mailAttemptStatus" in row &&
            row.mailAttemptStatus !== "processing" &&
            row.mailAttemptStatus !== "uncertain";
          const number = row.number ? `${typeLabel(row)} ${row.number}` : typeLabel(row);
          return (
            <li key={row.id} className={`${ROW_GRID} py-2.5 text-sm`}>
              <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-2">
                {selectable && eligible ? (
                  <input
                    type="checkbox"
                    name="id"
                    value={row.id}
                    aria-label={`${row.partnerName} ${row.title ?? number} を選択`}
                    className="size-4 shrink-0 accent-primary"
                  />
                ) : null}
                <div className="min-w-0">
                  <Link
                    href={row.partnerId ? `/settings/partners/${row.partnerId}` : detail}
                    className="block truncate font-bold underline-offset-4 hover:underline"
                  >
                    {row.partnerName}
                  </Link>
                  <Link
                    href={detail}
                    className="block truncate text-xs text-muted underline-offset-4 hover:underline"
                  >
                    {row.title ? `${number} · ${row.title}` : number}
                  </Link>
                </div>
              </div>
              <div className="hidden truncate md:block">
                {row.dueDate ? formatDate(row.dueDate) : "—"}
              </div>
              <div className="num col-start-2 row-start-1 text-right font-bold whitespace-nowrap md:col-start-3">
                {formatYenDisplay(row.amount)}
                <span className="ml-1 text-xs md:sr-only">円</span>
              </div>
              <div
                className={`col-start-1 row-start-2 flex min-w-0 items-center gap-2 text-xs md:col-start-4 md:row-start-1 md:text-sm ${statusClass}`}
              >
                <span className="min-w-0 truncate text-muted md:hidden" title={number}>
                  {row.number ?? typeLabel(row)}
                </span>
                <span className="shrink-0 whitespace-nowrap">{status}</span>
              </div>
              <div className="col-start-2 row-start-2 justify-self-end whitespace-nowrap md:col-start-5 md:row-start-1">
                <ButtonLink
                  href={action.href}
                  size="sm"
                  variant={action.label === "詳細を開く" ? "ghost" : "primary"}
                >
                  {action.label}
                </ButtonLink>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
  return selectable ? <SendSelection list={list}>{table}</SendSelection> : table;
}
