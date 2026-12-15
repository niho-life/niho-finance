import {
  getDepositAllocationResult,
  listStatementDeposits,
  loadDepositReview,
  todayInJapan,
} from "@niho-finance/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { DepositForm } from "../_components/deposit-form";
import { salesListHref } from "@/lib/sales-query";
import { CancelDepositButton } from "../_components/deposit-result";

export const metadata: Metadata = { title: "入金明細の照合" };
const yen = (amount: bigint) => `${formatYenDisplay(amount)} 円`;

function queryId(value: string | string[] | undefined) {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : undefined;
}

export default async function ApplyDepositPage({ searchParams }: PageProps<"/invoices/apply">) {
  const params = await searchParams;
  const statement = queryId(params.statement);
  if (!statement) notFound();
  const group = queryId(params.result);
  const target = queryId(params.target);
  const fromSales = params.from === "sales";
  const fromActions = params.from === "actions";
  const viaReceivables = fromSales || params.from === "receivables";
  const backSearch = new URLSearchParams({ tab: "statements" });
  if (target) backSearch.set("target", target);
  const statementFilters =
    typeof params.list === "string" && params.list.length <= 1000
      ? new URLSearchParams(params.list)
      : new URLSearchParams();
  const kept = new URLSearchParams();
  for (const key of ["wallet", "status", "q", "by", "page"]) {
    const value = statementFilters.get(key);
    if (value) kept.set(key, value);
  }
  if (params.view === "partial") backSearch.set("view", "partial");
  const back = fromActions
    ? "/actions"
    : fromSales
      ? salesListHref(params.list)
      : viaReceivables
        ? `/receivables?${backSearch}`
        : kept.size
          ? `/statements?${kept}`
          : "/statements";
  const query = new URLSearchParams({ statement });
  if (fromActions) query.set("from", "actions");
  else if (viaReceivables) query.set("from", fromSales ? "sales" : "receivables");
  if (target) query.set("target", target);
  if (fromSales && typeof params.list === "string" && params.list.length <= 1000) {
    query.set("list", params.list);
  } else if (kept.size) query.set("list", kept.toString());
  if (params.view === "partial") query.set("view", "partial");
  const prisma = await db();
  const [review, result] = await Promise.all([
    loadDepositReview(prisma, statement, todayInJapan()),
    getDepositAllocationResult(prisma, statement, group),
  ]);
  if (!review) notFound();
  const next =
    result && group
      ? (await listStatementDeposits(prisma, {})).find((item) => item.id !== statement)
      : null;
  const { deposit, problem, choices } = review;

  return (
    <>
      <PageHeader
        title="入金明細の照合"
        back={{ href: back, label: fromActions ? "要対応" : viaReceivables ? "入金明細" : "明細" }}
      />
      <section
        aria-label="入金明細"
        className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-4 py-3"
      >
        <div className="min-w-0">
          <p className="font-bold break-words">{deposit.description}</p>
          <p className="text-[13px] break-words text-muted">
            {formatDate(deposit.date)} · {deposit.walletName} · 入金額 {yen(deposit.amount)}
          </p>
        </div>
        <p className="text-right">
          <span className="mr-2 text-[13px] text-muted">未照合残額</span>
          <strong className="num">{yen(deposit.remaining)}</strong>
        </p>
      </section>
      {result ? (
        <section
          aria-label="照合結果"
          className="mb-4 rounded-xl border border-border bg-surface-2 p-3"
        >
          <h2 className="font-bold">{group ? "照合結果" : "入金照合の履歴"}</h2>
          <p className="mt-1 text-[13px]">
            振込手数料 {yen(result.rows.reduce((total, row) => total + row.fee, 0n))} ·
            明細の未照合残額 {yen(result.deposit.remaining)}
          </p>
          <ul className="mt-2 divide-y divide-border">
            {result.rows.map((row) => (
              <li key={row.journalEntryId} className="flex flex-wrap items-center gap-2 py-2">
                <span className="min-w-0 flex-1 break-words">
                  {row.journal.description} · {yen(row.amount + row.fee)}
                  <span className="ml-2 text-[13px] text-muted">
                    {row.paid ? "入金済み" : "一部入金"}
                  </span>
                </span>
                <ButtonLink href={`/entries/${row.journal.id}`} size="sm">
                  仕訳を見る
                </ButtonLink>
                <CancelDepositButton statement={statement} journalEntryId={row.journalEntryId} />
              </li>
            ))}
          </ul>
          {next ? (
            <ButtonLink
              size="sm"
              variant="primary"
              href={`/invoices/apply?${new URLSearchParams({ ...Object.fromEntries(query), statement: next.id })}`}
            >
              次の明細を照合
            </ButtonLink>
          ) : null}
        </section>
      ) : null}
      {problem ? (
        <p className="rounded-lg bg-surface-2 px-4 py-3 text-[14px] text-muted">{problem}</p>
      ) : choices.length ? (
        <DepositForm
          statementId={statement}
          remaining={deposit.remaining.toString()}
          targetId={target}
          fromActions={fromActions}
          resultUrl={`/invoices/apply?${query}`}
          choices={choices.map(({ balance, ...choice }) => ({
            ...choice,
            balance: balance.toString(),
          }))}
        />
      ) : (
        <EmptyState
          title="この入金に配分できる取引がありません"
          action={
            <ButtonLink href={back} size="sm">
              入金待ちを確認
            </ButtonLink>
          }
        />
      )}
    </>
  );
}
