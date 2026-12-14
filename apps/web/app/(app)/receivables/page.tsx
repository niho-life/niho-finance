import {
  getManualOpenTrade,
  listManualOpenTrades,
  listReceivableInvoices,
  todayInJapan,
} from "@niho-finance/db";
import type { Metadata } from "next";
import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { db } from "@/lib/data";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { ManualTradeList } from "../_manual-trades/view";
import { documentName } from "../invoices/_components/list-query";

export const metadata: Metadata = { title: "入金確認" };

const views = [
  { key: "open", label: "入金待ち", href: "/receivables" },
  { key: "late", label: "期限超過", href: "/receivables?status=late" },
  { key: "paid", label: "入金済み", href: "/receivables?status=paid" },
] as const;

export default async function ReceivablesPage({ searchParams }: PageProps<"/receivables">) {
  const params = await searchParams;
  const status = params.status === "late" || params.status === "paid" ? params.status : "open";
  const pageNumber =
    typeof params.page === "string" && /^\d{1,8}$/.test(params.page) ? Number(params.page) : 1;
  const prisma = await db();
  const today = todayInJapan();
  const registeredId =
    typeof params.registered === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(params.registered)
      ? params.registered
      : null;
  const [result, manualTrades, registered] = await Promise.all([
    listReceivableInvoices(prisma, { status, page: pageNumber, today }),
    listManualOpenTrades(prisma, "receivable", { status, today }),
    registeredId ? getManualOpenTrade(prisma, registeredId) : null,
  ]);
  return (
    <>
      <PageHeader title="入金確認" back={{ href: "/", label: "ホーム" }} />
      <nav aria-label="入金状況" className="mb-4 flex flex-wrap gap-2">
        {views.map((view) => (
          <ButtonLink
            key={view.key}
            href={view.href}
            aria-current={status === view.key ? "page" : undefined}
            variant={status === view.key ? "primary" : "secondary"}
            size="sm"
          >
            {view.label}
          </ButtonLink>
        ))}
      </nav>
      <ManualTradeList
        items={manualTrades}
        registered={registered?.direction === "receivable" ? registered : null}
      />
      {result.rows.length === 0 ? (
        manualTrades.length > 0 ? null : (
          <EmptyState
            title={
              status === "paid"
                ? "入金済みの請求はありません"
                : status === "late"
                  ? "期限を過ぎた入金はありません"
                  : "入金待ちの請求はありません"
            }
          />
        )
      ) : (
        <ul
          className="divide-y divide-border rounded-xl border border-border"
          aria-label="請求の入金状況"
        >
          {result.rows.map((row) => (
            <li
              key={row.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-3 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(6rem,auto)_minmax(6rem,auto)]"
            >
              <div className="min-w-0">
                <Link
                  href={`/invoices/${row.id}`}
                  className="font-bold break-words underline underline-offset-4"
                >
                  {row.title || documentName(row)}
                </Link>
                <p className="break-words text-[13px] text-muted">{row.partnerName}</p>
              </div>
              <div className="col-start-2 row-start-1 text-right sm:col-start-3">
                <p className="text-[12px] text-muted">
                  {status === "paid" ? "請求額" : "未入金額"}
                </p>
                <p className="num font-bold">
                  {formatYenDisplay(status === "paid" ? row.total : (row.balance ?? 0n))} 円
                </p>
              </div>
              <div className="col-span-2 flex flex-wrap gap-x-2 text-[13px] sm:col-start-2 sm:row-start-1 sm:flex-col">
                <span className="text-muted">
                  期日 {row.dueDate ? formatDate(row.dueDate) : "未設定"}
                </span>
                {row.overdue ? <span className="font-bold text-warn">期限超過</span> : null}
                {row.balance !== null && row.balance > 0n && row.balance < row.total ? (
                  <span>一部入金</span>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pagination
        {...result}
        href={(page) => {
          const query = new URLSearchParams();
          if (status !== "open") query.set("status", status);
          if (page > 1) query.set("page", String(page));
          return query.size ? `/receivables?${query}` : "/receivables";
        }}
      />
    </>
  );
}
