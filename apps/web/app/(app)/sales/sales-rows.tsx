import type { SalesRow } from "@niho-finance/db";
import { daysBetween, INVOICE_STATUS_LABELS, type CalendarDate } from "@niho-finance/ledger";
import Link from "next/link";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { formatDate, formatYenDisplay } from "@/lib/format";
import type { SalesQuery } from "@/lib/sales-query";
import { detailHref, editInvoiceHref } from "../invoices/_components/list-query";
import { receiptDetailHref } from "./receipt-links";
import { SendSelection } from "./send/selection";

function documentHref(row: SalesRow, list: string): string {
  if (row.type === "manual")
    return `/receivables/manual/${row.id}?list=${encodeURIComponent(list)}`;
  if (row.type === "receipt") return receiptDetailHref(row.id, list);
  return row.status === "draft" && !row.approvalPending
    ? editInvoiceHref(row.id, list, true)
    : detailHref(row.id, list);
}

function statusLabel(row: SalesRow, today: CalendarDate): string {
  if (row.approvalPending) return "申請中";
  const partial = row.total !== undefined && row.amount > 0n && row.amount < row.total;
  if (row.queue === "overdue" && row.dueDate)
    return `期日超過 ${daysBetween(row.dueDate, today)} 日${partial ? " · 一部入金" : ""}`;
  if (row.type === "receipt" && row.queue === "sent") return "送付済み";
  if (row.queue === "receivable") return partial ? "一部入金" : "入金待ち";
  if ("mailAttemptStatus" in row && row.mailAttemptStatus === "processing") return "送付処理中";
  if ("mailAttemptStatus" in row && row.mailAttemptStatus === "uncertain") return "結果確認中";
  if (row.queue === "ordered") return "受注済み";
  if (row.queue === "billed") return "請求済み";
  if (
    row.type === "quote" &&
    row.dueDate &&
    row.dueDate < today &&
    row.status !== "draft" &&
    row.status !== "void"
  ) {
    return "期限切れ";
  }
  if (row.mailScheduled) return "送付予約";
  if (row.queue === "awaiting-reply") return "回答待ち";
  if (row.queue === "awaiting-invoice") return "請求待ち";
  if (row.queue === "unsent") return "送付待ち";
  return INVOICE_STATUS_LABELS[row.status];
}

const ADVANCE_COLUMNS = {
  columns: "minmax(0,1.3fr) minmax(0,1fr) 94px 104px 104px 104px 104px",
  mobileColumns: "minmax(0,1fr) auto",
};

/** 種類「前受金」 (18 §20.7): what was received, used and is left of each 前受金の請求書. */
function AdvanceRows({
  rows,
  list,
  today,
}: {
  rows: SalesRow[];
  list: string;
  today: CalendarDate;
}) {
  return (
    <Table label="前受金の一覧">
      <TableHead {...ADVANCE_COLUMNS}>
        <Th>取引先</Th>
        <Th sm="hide">番号</Th>
        <Th sm="hide">発行日</Th>
        <Th sm="hide" align="right">
          請求額（円）
        </Th>
        <Th sm="hide" align="right">
          入金（円）
        </Th>
        <Th sm="hide" align="right">
          充当・返金（円）
        </Th>
        <Th align="right">残り（円）</Th>
      </TableHead>
      {rows.map((row) => {
        const number = row.number ?? "—";
        const state = row.advanceState ?? { received: 0n, used: 0n, remaining: 0n };
        const settled = row.queue === "paid";
        return (
          <TableRow
            {...ADVANCE_COLUMNS}
            key={row.id}
            className="relative hover:bg-surface-2"
            muted={row.status === "void"}
          >
            <Td className="min-w-0">
              <Link
                href={documentHref(row, list)}
                className="block break-words font-bold after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
              >
                <span className="relative">{row.partnerName}</span>
                {row.title ? (
                  <span className="relative block break-words text-xs font-normal text-muted">
                    {row.title}
                  </span>
                ) : null}
                <span className="relative block text-xs font-normal text-muted md:hidden">
                  {number} · {formatDate(row.issueDate)}
                </span>
                {settled ? null : (
                  <span
                    className={`relative block text-xs ${row.queue === "overdue" ? "font-bold text-warn" : "font-normal text-muted"}`}
                  >
                    {statusLabel(row, today)}
                  </span>
                )}
              </Link>
            </Td>
            <Td sm="hide" className="num break-words text-xs">
              {number}
            </Td>
            <Td sm="hide" className="num text-xs">
              {formatDate(row.issueDate)}
            </Td>
            <Td sm="hide" align="right">
              {formatYenDisplay(row.total ?? row.amount)}
            </Td>
            <Td sm="hide" align="right">
              {formatYenDisplay(state.received)}
            </Td>
            <Td sm="hide" align="right">
              {formatYenDisplay(state.used)}
            </Td>
            <Td align="right" className="font-bold">
              {formatYenDisplay(state.remaining)}
              <span className="block text-xs font-normal text-muted md:hidden">
                請求額 {formatYenDisplay(row.total ?? row.amount)}
              </span>
            </Td>
          </TableRow>
        );
      })}
    </Table>
  );
}

export function SalesRows({
  rows,
  query,
  list,
  today,
  orderPayments,
}: {
  rows: SalesRow[];
  query: Pick<SalesQuery, "queue"> & {
    type: SalesQuery["type"] | "purchase_order" | "payment_notice";
  };
  orderPayments?: Record<string, string>;
  list: string;
  today: CalendarDate;
}) {
  if (query.type === "advance") return <AdvanceRows rows={rows} list={list} today={today} />;
  const order = query.type === "purchase_order";
  const supplier = order || query.type === "payment_notice";
  const deadline = query.type === "invoice" || query.type === "quote" || supplier;
  const receipts = query.type === "receipt";
  const columns = {
    columns: order
      ? "minmax(0,1.4fr) minmax(0,1fr) 94px 108px 95px 78px minmax(0,0.8fr)"
      : receipts || deadline
        ? "minmax(0,1.4fr) minmax(0,1fr) 94px 108px 104px minmax(0,1fr)"
        : "minmax(0,1.4fr) minmax(0,1fr) 100px 108px minmax(0,1fr)",
    mobileColumns: "minmax(0,1fr) auto",
  };
  const combine =
    query.type === "quote" || query.type === "delivery"
      ? Object.fromEntries(
          rows.flatMap((row) =>
            "invoiced" in row
              ? [
                  [
                    row.id,
                    {
                      partnerId: row.partnerId,
                      pricesIncludeTax: row.pricesIncludeTax,
                      orderedQuote: row.orderedQuote,
                      eligible: (row.status === "issued" || row.status === "sent") && !row.invoiced,
                    },
                  ],
                ]
              : [],
          ),
        )
      : undefined;
  const table = (
    <Table label="書類の一覧">
      <TableHead {...columns}>
        <Th key="partner">取引先</Th>
        <Th key="number" sm="hide">
          番号
        </Th>
        <Th key="date" sm="hide">
          {query.type === "delivery" ? "納品日" : order ? "発注日" : supplier ? "通知日" : "発行日"}
        </Th>
        {deadline ? (
          <Th key="due" sm="hide">
            {query.type === "quote" ? "有効期限" : supplier ? "支払予定日" : "期日"}
          </Th>
        ) : null}
        <Th key="amount" align="right">
          金額（円）
        </Th>
        {receipts ? (
          <Th key="source" sm="hide">
            元の請求書
          </Th>
        ) : null}
        {order ? (
          <Th key="payments" sm="hide">
            支払予定
          </Th>
        ) : null}
        <Th key="status" sm="hide">
          状態
        </Th>
      </TableHead>
      {rows.map((row) => {
        const href = documentHref(row, list);
        const status = statusLabel(row, today);
        const selectable =
          row.type !== "manual" &&
          (query.queue !== "unsent" ||
            ("mailAttemptStatus" in row &&
              row.status === "issued" &&
              !row.sentAt &&
              !row.mailScheduled &&
              row.mailAttemptStatus !== "processing" &&
              row.mailAttemptStatus !== "uncertain"));
        const number = row.number ?? (row.type === "manual" ? "入金予定" : "—");
        return (
          <TableRow
            {...columns}
            key={row.id}
            className="relative hover:bg-surface-2"
            muted={row.status === "void"}
          >
            <Td key="partner" className="flex min-w-0 items-center gap-2">
              {selectable ? (
                <input
                  type="checkbox"
                  name="id"
                  value={row.id}
                  aria-label={`${row.partnerName} ${row.title ?? number} を選択`}
                  className="relative z-10 size-4 shrink-0 accent-primary"
                />
              ) : null}
              <div className="min-w-0">
                <Link
                  href={href}
                  className="block break-words font-bold after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
                >
                  <span className="relative">{row.partnerName}</span>
                  {"advance" in row && row.advance ? (
                    <span className="relative ml-2 rounded bg-track px-1.5 py-0.5 text-[11px] whitespace-nowrap text-muted">
                      前受金
                    </span>
                  ) : null}
                  {row.title ? (
                    <span className="relative block break-words text-xs font-normal text-muted">
                      {row.title}
                    </span>
                  ) : null}
                  <span className="relative block text-xs font-normal text-muted md:hidden">
                    {number} · {formatDate(row.issueDate)}
                  </span>
                </Link>
              </div>
            </Td>
            <Td key="number" sm="hide" className="num break-words text-xs">
              {number}
            </Td>
            <Td key="date" sm="hide" className="num text-xs">
              {formatDate(row.issueDate)}
            </Td>
            {deadline ? (
              <Td key="due" sm="hide" className="num text-xs">
                {formatDate(row.dueDate)}
              </Td>
            ) : null}
            <Td key="amount" align="right" className="font-bold">
              {formatYenDisplay(row.amount)}
              {row.total !== undefined && row.amount > 0n && row.amount < row.total
                ? ` / ${formatYenDisplay(row.total)}`
                : null}
              <span className="block text-xs font-normal text-muted md:hidden">{status}</span>
            </Td>
            {receipts ? (
              <Td key="source" sm="hide" className="num break-words text-xs">
                {row.type === "receipt" ? (row.invoiceNumber ?? "取引") : "—"}
              </Td>
            ) : null}
            {order ? (
              <Td key="payments" sm="hide" className="text-xs">
                {orderPayments?.[row.id] ?? "なし"}
              </Td>
            ) : null}
            <Td
              key="status"
              sm="hide"
              className={`text-xs ${row.queue === "overdue" ? "font-bold text-warn" : "text-muted"}`}
            >
              {status}
            </Td>
          </TableRow>
        );
      })}
    </Table>
  );
  return (
    <SendSelection
      key={list}
      list={list}
      unsent={query.queue === "unsent"}
      receipt={receipts}
      combine={combine}
      documents={rows.map(({ id, title, number, amount }) => ({
        id,
        title: title || number || "書類",
        amount: amount.toString(),
      }))}
    >
      {table}
    </SendSelection>
  );
}
