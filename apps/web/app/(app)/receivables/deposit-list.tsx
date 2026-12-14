import { fromDbDate, listStatementDeposits, type Db } from "@niho-finance/db";
import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState } from "@/components/ui/empty-state";
import { formatDate, formatYenDisplay } from "@/lib/format";

export async function DepositList({
  prisma,
  target,
  partial,
  page,
}: {
  prisma: Db;
  target?: string | undefined;
  partial: boolean;
  page: number;
}) {
  const [invoice, trade] = target
    ? await Promise.all([
        prisma.invoice.findUnique({
          where: { id: target },
          select: {
            title: true,
            issueDate: true,
            partner: { select: { name: true, nameKana: true } },
          },
        }),
        prisma.manualOpenTrade.findUnique({
          where: { id: target },
          select: {
            partner: { select: { name: true, nameKana: true } },
            journalEntry: { select: { description: true, entryDate: true } },
          },
        }),
      ])
    : [null, null];
  const item = invoice
    ? {
        name: invoice.partner.name,
        kana: invoice.partner.nameKana,
        date: fromDbDate(invoice.issueDate),
        title: invoice.title,
      }
    : trade
      ? {
          name: trade.partner.name,
          kana: trade.partner.nameKana,
          date: fromDbDate(trade.journalEntry.entryDate),
          title: trade.journalEntry.description,
        }
      : null;
  const deposits = await listStatementDeposits(prisma, {
    partnerNames: item ? [item.name, ...(item.kana ? [item.kana] : [])] : undefined,
    from: item?.date,
    partialOnly: partial,
  });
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
            href="/receivables?tab=statements"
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
            const query = new URLSearchParams({ statement: deposit.id, from: "receivables" });
            if (target) query.set("target", target);
            if (partial) query.set("view", "partial");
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
                  <ButtonLink href={`/invoices/apply?${query}`} variant="primary" size="sm">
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
        />
      )}
      <Pagination
        total={deposits.length}
        page={currentPage}
        pageCount={pageCount}
        href={(next) => {
          const query = new URLSearchParams({ tab: "statements" });
          if (target) query.set("target", target);
          if (partial) query.set("view", "partial");
          if (next > 1) query.set("page", String(next));
          return `/receivables?${query}`;
        }}
      />
    </>
  );
}
