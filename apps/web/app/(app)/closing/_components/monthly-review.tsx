import { payrollVisibility } from "@/lib/authz";
import {
  listMonthlyReviewItems,
  loadMonthlyReview,
  loadAgingReport,
  loadReportSource,
  loadMonthlyBookChecks,
  getMonthlyCloseAvailability,
  todayInJapan,
  type MonthlyReviewList,
} from "@niho-finance/db";
import { dateParts, isCalendarDate, lastDayOfMonth } from "@niho-finance/ledger";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { CLOSING_TABS } from "@/components/app-shell/nav-items";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { MonthEndBalance } from "./month-end-balance";
import { db } from "@/lib/data";
import { agingHref } from "../../reports/_lib/aging-query";
import { BookChecks } from "./book-checks";
import { MonthlyAdjustments, PrepaidExpenses } from "./monthly-adjustments";
import { MonthlyCloseButton } from "./monthly-close-button";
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

export async function MonthlyReview({
  params,
  canRecord,
  canChangeClose,
}: {
  params: Params;
  canRecord: boolean;
  canChangeClose: boolean;
}) {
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
  const visibility = await payrollVisibility();
  const [review, bookChecks] = await Promise.all([
    loadMonthlyReview(prisma, from, to, today, visibility),
    loadMonthlyBookChecks(prisma, from, to, visibility),
  ]);
  const closeAvailability = canRecord
    ? await getMonthlyCloseAvailability(prisma, month, today)
    : null;
  const asOf = to <= today ? to : today;
  const agingSource = await loadReportSource(prisma, visibility);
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
  const groups = [
    {
      label: "未処理の明細・証憑・明細待ちの経費",
      clear: "0 件",
      checks: [
        { key: "statements", count: review.statements },
        { key: "statementGaps", count: review.statementGaps },
        { key: "evidence", count: review.evidence },
        { key: "waiting", count: review.waiting },
        { key: "originals", count: review.originals },
      ],
    },
    {
      label: "口座の残高の差・期限の超過",
      clear: "差なし・超過なし",
      checks: [
        { key: "balances", count: review.balances.length },
        { key: "deadlines", count: review.deadlines },
      ],
    },
  ] as const;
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
        {review.expenseReports.count > 0 ? (
          <p className="mb-3 rounded-lg bg-surface-2 px-3 py-2 text-[13px]">
            対象月の承認待ち・差戻しの立替精算 {review.expenseReports.count} 件 ·{" "}
            {review.expenseReports.amount.toLocaleString("ja-JP")} 円
            <Link href="/expenses" className="ml-2 font-bold underline">
              立替精算を開く
            </Link>
          </p>
        ) : null}
        {review.payroll.length > 0 ? (
          <div role="status" className="mb-3 rounded-lg bg-surface-2 px-3 py-2 text-[13px]">
            <p className="font-bold">給与の預り金・未払金と納付予定に差があります</p>
            <ul className="mt-1 space-y-1">
              {review.payroll.map((row) => (
                <li key={row.name}>
                  {row.name} · 帳簿 {formatAmountDisplay(row.balance)} 円 · 予定{" "}
                  {formatAmountDisplay(row.expected)} 円 · 差 {formatAmountDisplay(row.difference)}{" "}
                  円
                </li>
              ))}
            </ul>
            {visibility.payrollDetail ? (
              <Link href="/payroll" className="mt-1 inline-block font-bold underline">
                給与の納付予定を開く
              </Link>
            ) : (
              <p>給与を扱う人が確かめます</p>
            )}
          </div>
        ) : null}
        <ul className="divide-y divide-border border-y border-border">
          {groups.map((group) => {
            const count = group.checks.reduce((sum, item) => sum + item.count, 0);
            return (
              <li
                key={group.label}
                className="flex flex-wrap items-start justify-between gap-2 py-3"
              >
                <span className="font-bold">{group.label}</span>
                {count === 0 ? (
                  <span className="text-sm font-bold">
                    <span aria-hidden="true">✓ </span>
                    {group.clear}
                  </span>
                ) : (
                  <details open={group.checks.some((item) => item.key === check) || undefined}>
                    <summary className="cursor-pointer text-sm font-bold">
                      {count.toLocaleString("ja-JP")} 件を確認する
                    </summary>
                    <ul className="mt-2 space-y-2 text-sm">
                      {group.checks
                        .filter((item) => item.count > 0)
                        .map((item) => (
                          <li key={item.key}>
                            <Link
                              href={
                                item.key === "deadlines"
                                  ? `/closing?tab=deadlines&status=overdue&through=${to}`
                                  : item.key === "statementGaps"
                                    ? "/imports"
                                    : reviewHref(month, item.key)
                              }
                              aria-current={item.key === check ? "page" : undefined}
                              className="hit-target underline underline-offset-4"
                            >
                              {item.key === "statementGaps" ? (
                                `明細の取り込み ${item.count} 口座`
                              ) : (
                                <>
                                  {item.key === "deadlines" ? "期限超過" : LABELS[item.key]}{" "}
                                  {item.count} 件
                                </>
                              )}
                            </Link>
                          </li>
                        ))}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      {review.balanceRows.length > 0 && review.balances.length === 0 && check !== "balances" ? (
        <Link href={reviewHref(month, "balances")} className="text-sm font-bold underline">
          口座残高を確認する
        </Link>
      ) : null}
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
            review.balanceRows.length ? (
              <ul className="divide-y divide-border border-y border-border">
                {review.balanceRows.map((wallet) => (
                  <li key={wallet.walletId} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="font-bold">{wallet.name}</p>
                      <p className="num text-[13px] text-muted">
                        仕訳 {formatAmountDisplay(wallet.ledgerBalance)} 円 ·{" "}
                        {wallet.manual ? "入力した残高" : "明細"}{" "}
                        {wallet.statementBalance === null
                          ? "未取得"
                          : `${formatAmountDisplay(wallet.statementBalance)} 円`}
                      </p>
                    </div>
                    <span className="num text-[13px] font-bold">
                      {wallet.difference === null
                        ? "未確認"
                        : wallet.difference === 0n
                          ? "照合済み"
                          : `差額 ${formatAmountDisplay(wallet.difference)} 円`}
                    </span>
                    {canRecord &&
                    to <= today &&
                    ["bank", "card", "stripe"].includes(wallet.kind) ? (
                      <MonthEndBalance
                        walletId={wallet.walletId}
                        date={to}
                        name={wallet.name}
                        initial={wallet.statementBalance?.toString() ?? ""}
                      />
                    ) : null}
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
      {review.prepaid && <PrepaidExpenses data={review.prepaid} month={month} canRecord={false} />}
      {review.adjustments && (
        <MonthlyAdjustments
          key={month}
          month={month}
          canRecord={canRecord}
          data={review.adjustments}
        />
      )}
      {closeAvailability ? (
        <section className="mt-6 border-t border-border py-4" aria-labelledby="monthly-close">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 id="monthly-close" className="text-[16px] font-extrabold">
                月次の締め
              </h2>
              <p className="mt-1 text-[13px] text-muted">締め日は {formatDate(to)} です。</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <MonthlyCloseButton month={month} availability={closeAvailability} />
              {canChangeClose &&
                closeAvailability.state === "closed" &&
                closeAvailability.canReopen && (
                  <Link
                    className="font-bold underline"
                    href={`/settings/fiscal-years?close=${closeAvailability.no}`}
                  >
                    締め日を変える
                  </Link>
                )}
            </div>
          </div>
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
