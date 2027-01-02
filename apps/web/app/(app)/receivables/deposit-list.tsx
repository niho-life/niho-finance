import {
  fromDbDate,
  tradeOrigin,
  getManualOpenTrade,
  carriedTradeCutoff,
  getInvoiceDetail,
  listStatementDeposits,
  todayInJapan,
  type Db,
} from "@niho-finance/db";
import { addDays, invoicePaymentStart } from "@niho-finance/ledger";
import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState } from "@/components/ui/empty-state";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { salesHref, salesQuery, type SalesQuery } from "@/lib/sales-query";

export async function DepositList({ prisma, query }: { prisma: Db; query: SalesQuery }) {
  const { target, page } = query;
  const partial = query.view === "partial";
  const [invoice, trade] = target
    ? await Promise.all([
        prisma.invoice.findUnique({
          where: { id: target },
          select: {
            title: true,
            advance: true,
            issueDate: true,
            journalEntry: { select: { entryDate: true } },
            partner: { select: { name: true, nameKana: true, id: true } },
          },
        }),
        getManualOpenTrade(prisma, target),
      ])
    : [null, null];
  const item =
    invoice && (invoice.advance || invoice.journalEntry)
      ? {
          partnerId: invoice.partner.id,
          name: invoice.partner.name,
          kana: invoice.partner.nameKana,
          date: invoicePaymentStart(
            fromDbDate(invoice.issueDate),
            fromDbDate(invoice.journalEntry?.entryDate ?? invoice.issueDate),
          ),
          title: invoice.title,
        }
      : trade && tradeOrigin(trade).active
        ? {
            partnerId: trade.partnerId,
            name: trade.partner.name,
            kana: trade.partner.nameKana,
            date: trade.journalEntryId
              ? tradeOrigin(trade).date
              : addDays((await carriedTradeCutoff(prisma)).date, 1),
            title: tradeOrigin(trade).title,
          }
        : null;
  const partner = item
    ? await prisma.partner.findUnique({
        where: { id: item.partnerId },
        select: { mergedIntoId: true },
      })
    : null;
  const aliases = item
    ? await prisma.partnerPayerName.findMany({
        where: { partnerId: partner?.mergedIntoId ?? item.partnerId, partner: { isActive: true } },
        select: { name: true },
      })
    : [];
  const deposits = await listStatementDeposits(prisma, {
    partnerNames: item
      ? [item.name, ...aliases.map((row) => row.name), ...(item.kana ? [item.kana] : [])]
      : undefined,
    from: item?.date,
    partialOnly: partial,
  });
  const reminderInvoice =
    invoice && target && deposits.length === 0
      ? await getInvoiceDetail(prisma, target, { today: todayInJapan() })
      : null;
  const canRemind = Boolean(
    reminderInvoice &&
    reminderInvoice.docType === "invoice" &&
    (reminderInvoice.status === "sent" || reminderInvoice.status === "issued") &&
    reminderInvoice.overdue &&
    reminderInvoice.balance !== null &&
    reminderInvoice.balance > 0n,
  );
  const pageSize = 50;
  const pageCount = Math.max(1, Math.ceil(deposits.length / pageSize));
  const currentPage = Math.max(1, Math.min(pageCount, page));
  const pageRows = deposits.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  return (
    <>
      {item ? (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-[13px]">
          <span>
            対象 {item.title || item.name} · {item.name}
          </span>
          <Link
            className="font-bold underline underline-offset-4"
            href={salesHref({ ...query, target: undefined, view: undefined, page: 1 })}
          >
            絞り込みを外す
          </Link>
        </div>
      ) : null}
      {deposits.length ? (
        <ul
          className="divide-y divide-border rounded-xl border border-border"
          aria-label="入金明細"
        >
          {pageRows.map((deposit) => {
            const apply = new URLSearchParams({
              statement: deposit.id,
              from: "sales",
              list: salesQuery({ ...query, page: currentPage }),
            });
            if (target) apply.set("target", target);
            return (
              <li
                key={deposit.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(7rem,auto)_minmax(6rem,auto)]"
              >
                <div className="min-w-0">
                  <p className="font-bold break-words">{deposit.description}</p>
                  <p className="text-[13px] text-muted">
                    {formatDate(deposit.date)} · {deposit.walletName}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[12px] text-muted">未照合残額</p>
                  <p className="num font-bold">{formatYenDisplay(deposit.remaining)} 円</p>
                  {deposit.remaining < deposit.amount ? (
                    <p className="text-[12px] text-muted">一部照合</p>
                  ) : null}
                </div>
                <div className="col-start-2 justify-self-end sm:col-start-3 sm:row-start-1">
                  <ButtonLink href={`/invoices/apply?${apply}`} variant="primary" size="sm">
                    照合する
                  </ButtonLink>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          title={item ? "条件に合う入金明細がありません" : "未照合の入金明細はありません"}
          action={
            invoice && target ? (
              <InvoiceDepositEmptyActions target={target} query={query} canRemind={canRemind} />
            ) : null
          }
        />
      )}
      <Pagination
        total={deposits.length}
        page={currentPage}
        pageCount={pageCount}
        href={(next) => salesHref({ ...query, page: next })}
      />
    </>
  );
}

export function InvoiceDepositEmptyActions({
  target,
  query,
  canRemind,
}: {
  target: string;
  query: SalesQuery;
  canRemind: boolean;
}) {
  const list = encodeURIComponent(salesQuery(query));
  return (
    <>
      <ButtonLink href={`/invoices/${target}?list=${list}`} size="sm">
        請求書を開く
      </ButtonLink>
      {canRemind ? (
        <ButtonLink
          href={`/invoices/${target}?list=${list}#invoice-sending`}
          variant="primary"
          size="sm"
        >
          催促のメールを送る
        </ButtonLink>
      ) : null}
    </>
  );
}
