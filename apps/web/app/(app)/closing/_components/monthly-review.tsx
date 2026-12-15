import {
  listMonthlyReviewItems,
  loadMonthlyReview,
  loadMonthlyBookChecks,
  todayInJapan,
  type MonthlyReviewList,
} from "@niho-finance/db";
import { dateParts, isCalendarDate, lastDayOfMonth } from "@niho-finance/ledger";
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { CLOSING_TABS } from "@/components/app-shell/nav-items";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { db } from "@/lib/data";
import { BookChecks } from "./book-checks";
import { formatAmountDisplay, formatDate, formatMonth } from "@/lib/format";

type Check = MonthlyReviewList | "balances";
type Params = Record<string, string | string[] | undefined>;

function value(params: Params, key: string) {
  const raw = params[key];
  return (Array.isArray(raw) ? raw[0] : raw) ?? "";
}

function reviewHref(month: string, check?: Check, page?: number) {
  const query = new URLSearchParams({ tab: "review", month });
  if (check) query.set("check", check);
  if (page && page > 1) query.set("page", String(page));
  return `/closing?${query}`;
}

const LABELS: Record<Check, string> = {
  statements: "未処理の明細",
  evidence: "確認が必要な証憑",
  waiting: "明細待ちの経費",
  originals: "原本待ち",
  balances: "口座残高の確認",
};

export async function MonthlyReview({ params }: { params: Params }) {
  const today = todayInJapan();
  const rawMonth = value(params, "month");
  const month =
    /^\d{4}-\d{2}$/.test(rawMonth) && isCalendarDate(`${rawMonth}-01`)
      ? rawMonth
      : today.slice(0, 7);
  const from = `${month}-01`;
  if (!isCalendarDate(from)) throw new Error("Invalid month");
  const { year, month: monthNumber } = dateParts(from);
  const to = lastDayOfMonth(year, monthNumber);
  const rawCheck = value(params, "check");
  const check = (["statements", "evidence", "waiting", "originals", "balances"] as const).find(
    (key) => key === rawCheck,
  );
  const prisma = await db();
  const [review, bookChecks] = await Promise.all([
    loadMonthlyReview(prisma, from, to, today),
    loadMonthlyBookChecks(prisma, from, to),
  ]);
  const detail =
    check && check !== "balances"
      ? await listMonthlyReviewItems(
          prisma,
          check,
          from,
          to,
          Number.parseInt(value(params, "page"), 10) || 1,
        )
      : null;
  const groups = [
    {
      title: "未処理の明細・確認が必要な証憑・明細待ちの経費",
      items: [
        { key: "statements", label: LABELS.statements, count: review.statements },
        { key: "evidence", label: LABELS.evidence, count: review.evidence },
        { key: "waiting", label: LABELS.waiting, count: review.waiting },
        { key: "originals", label: LABELS.originals, count: review.originals },
      ],
      status: `${(review.statements + review.evidence + review.waiting + review.originals).toLocaleString("ja-JP")} 件`,
    },
    {
      title: "口座の残高の差・期限の超過",
      items: [
        { key: "balances", label: LABELS.balances, count: review.balances.length },
        { key: "deadlines", label: "期限超過", count: review.deadlines },
      ],
      status: [
        review.balances.length ? `要確認 ${review.balances.length} 口座` : "差なし",
        review.deadlines ? `超過 ${review.deadlines} 件` : "超過なし",
      ].join(" · "),
    },
  ] as const;
  return (
    <>
      <SectionTabs section="closing" current="review" />
      <PageHeader
        title={CLOSING_TABS[0].label}
        meta={formatMonth(from)}
        actions={
          <form method="get" action="/closing" className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="tab" value="review" />
            <label className="text-[13px] font-bold" htmlFor="review-month">
              対象月
            </label>
            <input
              id="review-month"
              type="month"
              name="month"
              defaultValue={month}
              className="control min-h-9 w-auto"
            />
            <Button type="submit" size="sm">
              表示
            </Button>
          </form>
        }
      />
      <section aria-labelledby="review-checks" className="border-t border-border">
        <h2 id="review-checks" className="py-4 text-[16px] font-extrabold">
          締める前の確認
        </h2>
        <ul className="divide-y divide-border rounded-card border border-border">
          {groups.map(({ title, items, status }) => {
            const active = items.filter(({ count }) => count > 0);
            const summary = (
              <span className="min-w-0 flex-1">
                <span className="block break-words font-bold">{title}</span>
                <span className="num block text-sm text-muted">{status}</span>
              </span>
            );
            return (
              <li key={title}>
                {active.length ? (
                  <details open={active.some(({ key }) => key === check) || undefined}>
                    <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-3 hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
                      {summary}
                      <span className="shrink-0 text-sm font-bold underline underline-offset-4">
                        確認する
                      </span>
                    </summary>
                    <ul className="flex flex-wrap gap-2 px-3 pb-3" aria-label={title}>
                      {active.map(({ key, label, count }) => (
                        <li key={key}>
                          <Link
                            href={
                              key === "deadlines"
                                ? `/closing?tab=deadlines&status=overdue&through=${to}`
                                : `${reviewHref(month, key)}#review-detail`
                            }
                            aria-current={key === check ? "page" : undefined}
                            className="inline-flex min-h-8 items-center gap-2 rounded-lg border border-border px-2 text-xs font-bold hover:bg-surface-2 aria-[current=page]:bg-surface-2"
                          >
                            {label}{" "}
                            <span className="num">
                              {count.toLocaleString("ja-JP")} {key === "balances" ? "口座" : "件"}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : (
                  <div className="flex items-center gap-3 px-3 py-3">
                    <span role="img" aria-label="確認済み" className="font-bold text-primary-ink">
                      ✓
                    </span>
                    {summary}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      <BookChecks data={bookChecks} from={from} to={to} />
      {check ? (
        <section className="mt-6" aria-labelledby="review-detail">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 id="review-detail" className="text-[16px] font-extrabold">
              {LABELS[check]}
            </h2>
            <Link href={reviewHref(month)} className="text-[13px] font-bold text-muted underline">
              閉じる
            </Link>
          </div>
          {check === "balances" ? (
            review.balances.length ? (
              <ul className="divide-y divide-border border-y border-border">
                {review.balances.map((wallet) => (
                  <li key={wallet.walletId} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="font-bold">{wallet.name}</p>
                      <p className="num text-[13px] text-muted">
                        仕訳 {formatAmountDisplay(wallet.ledgerBalance)} 円 · 明細{" "}
                        {wallet.statementBalance === null
                          ? "未取得"
                          : `${formatAmountDisplay(wallet.statementBalance)} 円`}
                      </p>
                    </div>
                    <span className="num text-[13px] font-bold">
                      {wallet.difference === null
                        ? "未確認"
                        : `差額 ${formatAmountDisplay(wallet.difference)} 円`}
                    </span>
                    <Link
                      href={`/actions/statements?wallet=${encodeURIComponent(wallet.walletId)}`}
                      className="text-[13px] font-bold underline"
                    >
                      明細を開く
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">確認する口座はありません</p>
            )
          ) : detail ? (
            <>
              <ul className="divide-y divide-border border-y border-border">
                {detail.rows.map((row) => (
                  <li key={row.id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1 basis-48">
                      <Link
                        href={row.href}
                        className="break-words font-bold underline underline-offset-4"
                      >
                        {row.title}
                      </Link>
                      <p className="text-[13px] text-muted">
                        {row.date ? formatDate(row.date) : "日付未入力"}
                        {row.detail ? ` · ${row.detail}` : ""}
                      </p>
                    </div>
                    {row.amount !== null ? (
                      <span className="num text-[13px]">{formatAmountDisplay(row.amount)} 円</span>
                    ) : null}
                  </li>
                ))}
              </ul>
              {detail.total === 0 ? (
                <p className="py-3 text-sm text-muted">確認する項目はありません</p>
              ) : null}
              <Pagination
                page={detail.page}
                pageCount={detail.pageCount}
                total={detail.total}
                href={(page) => reviewHref(month, check, page)}
              />
            </>
          ) : null}
        </section>
      ) : null}
      {review.receivables > 0 ? (
        <section className="mt-6 border-t border-border py-4">
          <h2 className="text-[16px] font-extrabold">参考：入金待ち</h2>
          <p className="mt-1 text-[13px] text-muted">
            {review.receivables.toLocaleString("ja-JP")} 件
          </p>
          <Link
            href="/sales?queue=receivable"
            className="mt-2 inline-block text-[13px] font-bold underline"
          >
            入金待ちを開く
          </Link>
        </section>
      ) : null}
      <div className="mt-6 border-t border-border pt-4">
        <ButtonLink href="/settings/fiscal-years" size="sm">
          会計期間を開く
        </ButtonLink>
      </div>
    </>
  );
}
