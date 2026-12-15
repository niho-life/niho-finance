import { ACTION_CATEGORY_LABELS, type ActionCategory, type ActionItem } from "@niho-finance/db";
import { daysBetween, type CalendarDate } from "@niho-finance/ledger";
import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { actionHref } from "@/lib/action-center-view";
import { formatDate } from "@/lib/format";
import { signedAmount } from "../statements/_components/model";

export function ActionSummary({
  total,
  counts,
  urgent,
  today,
}: {
  total: number;
  counts: Record<ActionCategory, number>;
  urgent: readonly ActionItem[];
  today: CalendarDate;
}) {
  return (
    <section
      aria-labelledby="action-summary-title"
      className="rounded-card border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          className="flex flex-wrap items-baseline gap-2 text-[15px] font-extrabold"
          id="action-summary-title"
        >
          要対応{" "}
          <span className="num text-[13px] font-semibold text-muted">
            {total.toLocaleString("ja-JP")} 件
          </span>
        </h2>
        {total ? (
          <ButtonLink href="/actions" size="sm">
            要対応を開く
          </ButtonLink>
        ) : null}
      </div>
      {total ? (
        <>
          <ul aria-label="分類別の件数" className="my-3 flex flex-wrap gap-2">
            {(Object.keys(ACTION_CATEGORY_LABELS) as ActionCategory[]).map((category) => (
              <li key={category}>
                <Link
                  href={actionHref({ category })}
                  className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border px-3 text-[13px] font-semibold hover:border-border-2"
                >
                  {ACTION_CATEGORY_LABELS[category]}
                  <span className="num text-muted">{counts[category].toLocaleString("ja-JP")}</span>
                </Link>
              </li>
            ))}
          </ul>
          <ul aria-label="急ぐ作業" className="divide-y divide-border border-t border-border">
            {urgent.map((item) => {
              const amount = item.amount ?? null;
              const days = item.dueDate ? daysBetween(today, item.dueDate) : null;
              const status =
                days === null
                  ? item.status
                  : days < 0
                    ? `${-days} 日超過`
                    : days === 0
                      ? "本日が期日"
                      : `あと ${days} 日`;
              return (
                <li key={item.key}>
                  <Link
                    href={actionHref({ category: item.category, item: item.key })}
                    className="flex flex-wrap items-baseline justify-between gap-x-2 py-2 text-[13px] hover:text-primary-ink"
                  >
                    <span className="min-w-0 font-semibold break-words">{item.title}</span>
                    <span className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted">
                      {amount === null ? null : (
                        <span className="num">{signedAmount(amount)} 円</span>
                      )}
                      {item.dueDate ? (
                        <span className="num">{formatDate(item.dueDate)}</span>
                      ) : null}
                      <span className={days !== null && days < 0 ? "text-danger" : undefined}>
                        {status}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <p className="mt-2 text-[13px] text-muted">要対応はありません</p>
      )}
    </section>
  );
}
