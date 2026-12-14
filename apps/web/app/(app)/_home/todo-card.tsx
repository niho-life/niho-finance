import type { HomeTodo } from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import Link from "next/link";
import { HomeCard } from "./card";
import { formatDate } from "@/lib/format";

/** A row of 「やること」: S7's sources (`HOME_TODO_SOURCES`) and S2's setup rows. */
export interface TodoRow {
  key: string;
  badge: string | null;
  tone: HomeTodo["tone"];
  label: string;
  href: string | null;
  dueDate?: CalendarDate;
}

const BADGE: Readonly<Record<HomeTodo["tone"], string>> = {
  count: "bg-track text-text font-extrabold",
  warn: "bg-warn-soft text-warn font-extrabold",
  date: "bg-surface-2 text-muted font-bold text-[12px]",
};

function RowContent({ row }: { row: TodoRow }) {
  return (
    <>
      {row.badge ? (
        <span
          className={`num inline-flex min-w-[2.25rem] shrink-0 justify-center rounded-lg px-1.5 py-0.5 text-[13px] ${BADGE[row.tone]}`}
        >
          {row.badge}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 text-[14px]">{row.label}</span>
      {row.href ? (
        <span aria-hidden="true" className="text-muted-2">
          ›
        </span>
      ) : null}
    </>
  );
}

/**
 * やること (14-reports §9): one list of the lanes' rows and the setup rows. A row is badge (count or
 * date) ・ text ・ 「›」, and the whole row is the way to its screen (at least 44px high). Rows with
 * nothing to do are not there; with none at all, 「今日やることはありません」.
 */
export function TodoCard({
  rows,
  className = "",
  title = "やること",
  summary = false,
}: {
  rows: readonly TodoRow[];
  className?: string;
  title?: string;
  summary?: boolean;
}) {
  const total = rows.reduce(
    (count, row) => count + (row.tone === "date" ? 1 : Number(row.badge)),
    0,
  );
  const urgent = rows
    .filter((row): row is TodoRow & { dueDate: CalendarDate } => row.dueDate !== undefined)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.key.localeCompare(b.key))
    .slice(0, 3);

  return (
    <HomeCard
      id="home-todo"
      title={title}
      aside={summary ? `${total} 件` : undefined}
      className={className}
    >
      {summary && urgent.length > 0 ? (
        <div className="mb-2.5 border-b border-border pb-2.5">
          <p className="mb-1 text-[12px] font-bold text-muted">期限の近い項目</p>
          <ul className="flex flex-col">
            {urgent.map((row) => (
              <li key={row.key}>
                {row.href ? (
                  <Link
                    href={row.href}
                    className="flex min-h-9 items-center gap-2 rounded-md px-1 py-1 text-[13px] hover:bg-black/[0.02]"
                  >
                    <span className="num shrink-0 text-muted">{formatDate(row.dueDate)}</span>
                    <span className="min-w-0 flex-1">{row.label}</span>
                    <span aria-hidden="true" className="text-muted-2">
                      ›
                    </span>
                  </Link>
                ) : (
                  <div className="flex min-h-9 items-center gap-2 px-1 py-1 text-[13px]">
                    <span className="num shrink-0 text-muted">{formatDate(row.dueDate)}</span>
                    <span className="min-w-0 flex-1">{row.label}</span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {rows.length === 0 ? (
        <p className="py-1 text-[14px] text-muted">今日やることはありません</p>
      ) : (
        <ul className="flex flex-col">
          {rows.map((row) => {
            const line = "flex min-h-11 items-center gap-2.5 border-b border-border px-1 py-2";
            return (
              <li key={row.key} className="[&:last-child>*]:border-b-0">
                {row.href ? (
                  <Link href={row.href} className={`${line} hover:bg-black/[0.02]`}>
                    <RowContent row={row} />
                  </Link>
                ) : (
                  <div className={line}>
                    <RowContent row={row} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </HomeCard>
  );
}
