import Link from "next/link";
import { formatDate } from "@/lib/format";
import type { nextDeadlines } from "@/app/(app)/_home/next-deadlines";
export function Deadlines({
  today,
  deadlines,
}: {
  today: string;
  deadlines: ReturnType<typeof nextDeadlines>;
}) {
  return (
    <section aria-labelledby="next-deadlines" className="mb-6 max-w-3xl">
      <h2 id="next-deadlines" className="mb-2 font-extrabold">
        次の期限
      </h2>
      {deadlines.length ? (
        <ul className="divide-y divide-border rounded-card border border-border">
          {deadlines.map(({ key, title, dueDate, href }) => (
            <li key={key}>
              <Link
                href={href}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2.5 text-sm hover:bg-surface-2"
              >
                <span className="line-clamp-2 min-w-0 break-words font-semibold" title={title}>
                  {title}
                </span>
                <time className="num text-muted" dateTime={dueDate}>
                  {dueDate < today ? "期限超過 · " : ""}
                  {formatDate(dueDate)}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">未完了の期限はありません</p>
      )}
    </section>
  );
}
