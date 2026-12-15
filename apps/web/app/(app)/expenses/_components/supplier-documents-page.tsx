import {
  listOrderPayments,
  documentCsvExample,
  listPaymentNoticeSources,
  listSales,
  todayInJapan,
  type SalesQueue,
} from "@niho-finance/db";
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/form";
import { InfoButton } from "@/components/ui/info-button";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { newInvoiceHref } from "../../invoices/_components/list-query";
import { DocumentCsvImport } from "../../sales/csv/import-sheet";
import { SalesRows } from "../../sales/sales-rows";
import { ExpenseDocumentTabs } from "./expense-document-tabs";
import { SupplierNoticePicker } from "./supplier-notice-picker";

const STATES = [
  ["draft", "下書き"],
  ["unsent", "送付待ち"],
  ["sent", "送付済み"],
  ["all", "すべて"],
] as const satisfies readonly (readonly [SalesQueue, string])[];

export async function SupplierDocumentsPage({
  type,
  params,
}: {
  type: "purchase-order" | "payment-notice";
  params: Record<string, string | string[] | undefined>;
}) {
  await authorize("accountant");
  const isOrder = type === "purchase-order";
  const docType = isOrder ? "purchase_order" : "payment_notice";
  const queue = STATES.find(([key]) => key === params.queue)?.[0] ?? (isOrder ? "sent" : "unsent");
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const voided = params.status === "void";
  const page =
    typeof params.page === "string" && /^\d{1,8}$/.test(params.page) ? Number(params.page) : 1;
  const prisma = await db();
  const today = todayInJapan();
  const [data, sources] = await Promise.all([
    listSales(prisma, {
      type: docType,
      queue: voided ? "all" : queue,
      q,
      page,
      today,
      ...(voided ? { legacyStatus: "void" } : {}),
    }),
    isOrder ? [] : listPaymentNoticeSources(prisma, today),
  ]);
  const orders = isOrder
    ? await Promise.all(
        data.rows.map(async ({ id, amount }) => {
          const pays = await listOrderPayments(prisma, id);
          const allocated = pays.reduce((sum, row) => sum + row.amount, 0n);
          return [
            id,
            allocated >= amount && pays.length ? "すべて" : pays.length ? "一部" : "なし",
          ] as const;
        }),
      )
    : [];
  function query(nextQueue = queue, nextPage = 1, showVoided = false) {
    return new URLSearchParams({
      type,
      queue: nextQueue,
      ...(q ? { q } : {}),
      ...(nextPage > 1 ? { page: String(nextPage) } : {}),
      ...(showVoided ? { status: "void" } : {}),
    });
  }
  const list = query(queue, data.page, voided).toString();
  const label = isOrder ? "発注書" : "支払通知書";
  return (
    <>
      <PageHeader
        title="経費・支払"
        actions={
          <>
            {!isOrder ? (
              <InfoButton label="支払通知書の説明">
                仕入税額控除の根拠には相手の請求書を使います。
              </InfoButton>
            ) : null}
            <details className="relative">
              <summary className="cursor-pointer rounded-lg border border-border px-3 py-1.5 text-sm font-bold">
                その他
              </summary>
              <div className="absolute right-0 z-10 mt-1 grid w-44 gap-1 rounded-card border border-border bg-surface p-2 shadow-sm">
                <DocumentCsvImport type={docType} template={documentCsvExample} />
                <ButtonLink
                  href={`/expenses?${query("all", 1, !voided)}`}
                  size="sm"
                  variant="ghost"
                >
                  {voided ? "有効な書類" : "無効の書類"}
                </ButtonLink>
              </div>
            </details>
            {isOrder ? (
              <ButtonLink
                href={newInvoiceHref({ type: docType, list })}
                variant="primary"
                size="sm"
              >
                発注書を作る
              </ButtonLink>
            ) : (
              <SupplierNoticePicker
                list={list}
                rows={sources.map((row) => ({
                  ...row,
                  due: formatDate(row.due),
                  amount: formatYenDisplay(row.amount),
                }))}
              />
            )}
          </>
        }
      />
      <ExpenseDocumentTabs active={type} />
      <nav aria-label={`${label}の状態`} className="mb-4 flex flex-wrap gap-1.5">
        {STATES.map(([key, name]) => (
          <Link
            key={key}
            href={`/expenses?${query(key)}`}
            aria-current={!voided && key === queue ? "page" : undefined}
            className="rounded-full border border-border px-3 py-1.5 text-sm font-bold hover:bg-surface-2 aria-[current=page]:bg-track"
          >
            {name} <span className="num text-xs text-muted">{data.counts[key]}</span>
          </Link>
        ))}
      </nav>
      <form action="/expenses" role="search" className="mb-4 flex flex-wrap items-center gap-2">
        <input type="hidden" name="type" value={type} />
        <input type="hidden" name="queue" value={queue} />
        {voided ? <input type="hidden" name="status" value="void" /> : null}
        <Input
          name="q"
          type="search"
          aria-label="取引先・番号・件名"
          placeholder="取引先・番号・件名"
          defaultValue={q}
          className="max-w-64"
        />
        <Button type="submit" size="sm">
          絞り込む
        </Button>
      </form>
      {data.rows.length ? (
        <>
          <SalesRows
            rows={data.rows}
            query={{ type: docType, queue }}
            list={list}
            today={today}
            orderPayments={Object.fromEntries(orders)}
          />
          <Pagination
            total={data.total}
            page={data.page}
            pageCount={data.pageCount}
            href={(next) => `/expenses?${query(queue, next, voided)}`}
          />
        </>
      ) : (
        <EmptyState title={`${label}がありません`} />
      )}
    </>
  );
}
