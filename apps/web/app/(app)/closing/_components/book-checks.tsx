import type { MonthlyBookCheck, MonthlyBookChecks } from "@niho-finance/db";
import { BOOK_CHECK_KINDS, BOOK_CHECK_LABELS, type CalendarDate } from "@niho-finance/ledger";
import { InfoButton } from "@/components/ui/info-button";
import { ButtonLink } from "@/components/ui/button";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { BookCheckVisibilityButton, ConfirmBookCheck } from "./book-check-controls";

function Finding({
  item,
  from,
  to,
}: {
  item: MonthlyBookCheck;
  from: CalendarDate;
  to: CalendarDate;
}) {
  const destination = item.destination;
  let href = `/books/transactions/${item.entryId}/correct`;
  let label = item.kind === "supplies" ? "固定資産にする" : "訂正する";
  if (item.kind === "cash") {
    href = `/books?tab=reports&report=cash&from=${from}&to=${to}`;
    label = "出納帳を開く";
  } else if (destination?.type === "ledger") {
    const query = new URLSearchParams({
      tab: "reports",
      report: "ledger",
      account: destination.accountId,
      period: "custom",
      from: item.fiscalYear && from < item.fiscalYear.startDate ? item.fiscalYear.startDate : from,
      to: item.date,
    });
    if (item.fiscalYear) query.set("fy", String(item.fiscalYear.no));
    if (destination.subAccountId) query.set("sub", destination.subAccountId);
    href = `/books?${query}`;
    label = "元帳を開く";
  } else if (destination?.type === "closing") {
    href = `/closing?tab=year-end&year=${destination.year}`;
    label = "決算を開く";
  } else if (destination?.type === "transaction") {
    href = `/books/transactions/${item.entryId}`;
    label = "取引を開く";
  }
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      <div className="min-w-0 grow basis-40">
        <div className="flex items-center gap-1 text-sm font-bold">
          <span className="break-words">{item.title}</span>
          {item.help ? <InfoButton label={item.title}>{item.help}</InfoButton> : null}
        </div>
        <p className="text-[13px] text-muted">
          {formatDate(item.date)}
          {item.detail ? ` · ${item.detail}` : ""}
          {item.kind === "previousYearOpen"
            ? " · 法定申告期限"
            : ` · ${formatYenDisplay(item.amount)} 円`}
        </p>
      </div>
      <div className="flex flex-wrap gap-1">
        <ButtonLink href={href} size="sm">
          {label}
        </ButtonLink>
        <ConfirmBookCheck
          kind={item.kind}
          from={from}
          to={to}
          target={item.key}
          title={item.title}
        />
      </div>
    </li>
  );
}

export function BookChecks({
  data,
  from,
  to,
}: {
  data: MonthlyBookChecks;
  from: CalendarDate;
  to: CalendarDate;
}) {
  return (
    <section aria-labelledby="book-checks" className="mt-6">
      <h2 id="book-checks" className="text-[16px] font-extrabold">
        帳簿の点検
        <span className="ml-2 num text-[13px] font-semibold text-muted">
          {data.open.length.toLocaleString("ja-JP")} 件
        </span>
      </h2>

      <div className="divide-y divide-border border-y border-border">
        {BOOK_CHECK_KINDS.filter((kind) => !data.hidden.includes(kind)).map((kind) => {
          const items = data.open.filter((item) => item.kind === kind);
          const total = items.reduce((sum, item) => sum + item.amount, 0n);
          return (
            <details key={kind} open={items.length > 0 || undefined} className="py-3">
              <summary className="cursor-pointer text-sm font-bold">
                {BOOK_CHECK_LABELS[kind]}{" "}
                <span className="num inline-block pl-1 text-[13px] text-muted">
                  {items.length} 件
                  {items.length && kind !== "previousYearOpen"
                    ? ` · 合計 ${formatYenDisplay(total)} 円`
                    : ""}
                </span>
              </summary>
              <div className="mt-2">
                {items.length ? (
                  <>
                    <ul className="divide-y divide-border">
                      {items.slice(0, 3).map((item) => (
                        <Finding key={item.key} item={item} from={from} to={to} />
                      ))}
                    </ul>
                    {items.length > 3 ? (
                      <details className="text-sm">
                        <summary className="cursor-pointer py-1 text-muted">
                          ほか {items.length - 3} 件
                        </summary>
                        <ul className="divide-y divide-border">
                          {items.slice(3).map((item) => (
                            <Finding key={item.key} item={item} from={from} to={to} />
                          ))}
                        </ul>
                      </details>
                    ) : null}
                  </>
                ) : (
                  <p className="text-[13px] text-muted">点検の対象はありません</p>
                )}
                <BookCheckVisibilityButton kind={kind} from={from} to={to} hidden={false} />
              </div>
            </details>
          );
        })}
      </div>
      {data.confirmed.length || data.hidden.length ? (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm font-bold">
            問題なしにした {data.confirmed.length} 件
          </summary>
          <ul className="mt-2 divide-y divide-border text-sm">
            {data.confirmed.map((item) => (
              <li key={item.kind + item.key} className="py-2">
                {item.title} · {BOOK_CHECK_LABELS[item.kind]}
                <p className="text-[13px] text-muted">{item.reason}</p>
              </li>
            ))}
            {data.hidden.map((kind) => (
              <li key={kind} className="flex flex-wrap items-center gap-2 py-2">
                <span className="grow">{BOOK_CHECK_LABELS[kind]}（非表示）</span>
                <BookCheckVisibilityButton kind={kind} from={from} to={to} hidden />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
