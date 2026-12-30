import Link from "next/link";
import { expenseQueueHref, EXPENSE_QUEUES, type ExpenseQueueFilters } from "../_lib/queue";

export interface ExpenseQueueCounts {
  due: number;
  overdue: number;
  claims: number;
  recorded: number;
  missingEvidence: number;
  all: number;
}

export function ExpenseQueueNav({
  filters,
  counts,
  contractCount,
  features,
}: {
  filters: ExpenseQueueFilters;
  counts: ExpenseQueueCounts;
  contractCount: number | null;
  /** 使う機能 (10 §4.9): a queue of a feature that is off stays while something is left in it. */
  features: { payables: boolean; expenseRequests: boolean };
}) {
  const countFor = (key: (typeof EXPENSE_QUEUES)[number]["key"]): number =>
    key === "missing-evidence" ? counts.missingEvidence : counts[key];
  const shown = EXPENSE_QUEUES.filter(({ key }) => {
    if (key === filters.queue || countFor(key) > 0) return true;
    if (key === "due" || key === "overdue") return features.payables;
    return key !== "claims" || features.expenseRequests;
  });

  return (
    <nav aria-label="経費・支払の状態" className="mb-4 flex flex-wrap items-center gap-2">
      {shown.map(({ key, label }) => {
        const active = filters.queue === key;
        return (
          <Link
            key={key}
            href={expenseQueueHref(filters, key)}
            aria-current={active ? "page" : undefined}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
              key === "all" && !active ? "border-transparent" : "border-border"
            } ${
              active
                ? "border-primary bg-surface text-primary"
                : "text-muted hover:bg-surface-2 hover:text-text"
            }`}
          >
            <span>{label}</span>
            <span className="num text-[12px] text-muted">{countFor(key)}</span>
          </Link>
        );
      })}
      {contractCount === null || !features.payables ? null : (
        <Link
          href="/payables/contracts"
          className="inline-flex min-h-9 items-center gap-1.5 px-2 text-sm font-semibold underline-offset-4 hover:underline"
        >
          <span>業務委託の契約</span>
          <span className="num text-xs">{contractCount}</span>
        </Link>
      )}
    </nav>
  );
}
