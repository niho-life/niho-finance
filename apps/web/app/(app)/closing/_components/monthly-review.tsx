import {
  listMonthlyReviewItems,
  loadMonthlyReview,
  loadAgingReport,
  loadReportSource,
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
import { agingHref } from "../../reports/_lib/aging-query";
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
  const asOf = to <= today ? to : today;
  const agingSource = await loadReportSource(prisma);
  const aging = await Promise.all([
    loadAgingReport(prisma, agingSource, "receivable", asOf),
    loadAgingReport(prisma, agingSource, "payable", asOf),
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
  const checks: { key: Check | "deadlines"; count: number; description: string }[] = [
    { key: "statements", count: review.statements, description: "対象月の明細" },
    { key: "evidence", count: review.evidence, description: "対象月と日付未入力の証憑" },
    { key: "waiting", count: review.waiting, description: "明細との照合待ち" },
    { key: "originals", count: review.originals, description: "メールから取得する原本" },
    { key: "balances", count: review.balances.length, description: "月末の仕訳と明細の残高" },
    { key: "deadlines", count: review.deadlines, description: "月末までに期限を過ぎたもの" },
  ];
  const hasChecks = checks.some((item) => item.count > 0);
  return (
    <>
      <SectionTabs section="closing" current="review" />
      <PageHeader title={CLOSING_TABS[0].label} meta={formatMonth(from)} />
      <form method="get" action="/closing" className="mb-4 flex flex-wrap items-center gap-2">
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
      <section aria-labelledby="review-checks" className="border-t border-border">
        <h2 id="review-checks" className="py-4 text-[16px] font-extrabold">
          締める前の確認
        </h2>
        {hasChecks ? (
          <ul className="divide-y divide-border border-y border-border">
            {checks.map((item) => {
              const selected = item.key === check;
              const href =
                item.key === "deadlines"
                  ? `/closing?tab=deadlines&status=overdue&through=${to}`
                  : reviewHref(month, item.key);
              return (
                <li key={item.key} className="flex items-center gap-x-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-bold">
                      {item.key === "deadlines" ? "期限超過" : LABELS[item.key]}
                    </p>
                    <p className="text-[13px] text-muted">{item.description}</p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-x-4 gap-y-1 min-[380px]:flex-row min-[380px]:items-center">
                    <span className="num text-[14px] font-bold">
                      {item.count.toLocaleString("ja-JP")} 件
                    </span>
                    {item.count > 0 ? (
                      <Link
                        href={href}
                        aria-current={selected ? "page" : undefined}
                        className={`text-[13px] font-bold underline underline-offset-4 ${selected ? "text-primary" : "text-text"}`}
                      >
                        確認する <span aria-hidden="true">›</span>
                      </Link>
                    ) : (
                      <span className="text-[13px] text-muted">確認なし</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="border-y border-border py-5">
            <p className="font-bold">確認が必要な項目はありません</p>
            <p className="mt-1 text-[13px] text-muted">
              対象月の確認を終えたら、決算の状況を確認できます。
            </p>
            <ButtonLink href="/closing?tab=year-end" size="sm" className="mt-3">
              決算を開く
            </ButtonLink>
          </div>
        )}
      </section>
      <BookChecks data={bookChecks} from={from} to={to} />
      {aging
        .filter(({ oldest }) => oldest > 0n)
        .map(({ side, oldest }) => (
          <p className="mt-2 text-sm" key={side}>
            <Link className="font-bold underline" href={agingHref(side, asOf)}>
              91日以上の{side === "receivable" ? "入金待ち" : "支払待ち"}を確認（
              {formatAmountDisplay(oldest)} 円）
            </Link>
          </p>
        ))}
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
              <p className="text-sm text-muted">確認する口座はありません。</p>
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
                <p className="py-3 text-sm text-muted">確認する項目はありません。</p>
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
            現在 {review.receivables.toLocaleString("ja-JP")}{" "}
            件。通常の入金待ちは締めの確認項目に含めません。
          </p>
          <Link
            href="/sales?queue=receivable"
            className="mt-2 inline-block text-[13px] font-bold underline"
          >
            入金待ちを開く
          </Link>
        </section>
      ) : null}
      <ul
        aria-label="関連する台帳と設定"
        className="mt-6 divide-y divide-border border-y border-border"
      >
        <li>
          <Link
            className="block py-3 font-semibold underline-offset-4 hover:underline"
            href="/closing/assets"
          >
            固定資産台帳
          </Link>
        </li>
        <li>
          <Link
            className="block py-3 font-semibold underline-offset-4 hover:underline"
            href="/settings/fiscal-years"
          >
            会計期間
          </Link>
        </li>
      </ul>
    </>
  );
}
