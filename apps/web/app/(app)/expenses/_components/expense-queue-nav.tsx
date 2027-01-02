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

interface ExpenseQueueOptions {
  filters: ExpenseQueueFilters;
  counts: ExpenseQueueCounts;
  contractCount: number | null;
  /** 使う機能 (10 §4.9): a queue of a feature that is off stays while something is left in it. */
  features: { books?: boolean; payables: boolean; expenseRequests: boolean };
}

export function expenseQueueLinks({
  filters,
  counts,
  contractCount,
  features,
}: ExpenseQueueOptions) {
  const countFor = (key: (typeof EXPENSE_QUEUES)[number]["key"]): number =>
    key === "missing-evidence" ? counts.missingEvidence : counts[key];
  const shown = EXPENSE_QUEUES.filter(({ key }) => {
    if (features.books === false && (key === "recorded" || key === "missing-evidence"))
      return false;
    if (key === filters.queue || countFor(key) > 0) return true;
    if (key === "due" || key === "overdue") return features.payables;
    return key !== "claims" || features.expenseRequests;
  });

  return {
    queues: shown.map(({ key, label }) => ({
      key,
      label,
      href: expenseQueueHref(filters, key),
      count: countFor(key),
    })),
    contracts: contractCount !== null && features.payables ? "/payables/contracts" : null,
  };
}

export function ExpenseQueueNav(options: ExpenseQueueOptions) {
  const { filters, contractCount } = options;
  const { queues, contracts } = expenseQueueLinks(options);
  return (
    <nav aria-label="経費・支払の状態" className="mb-4 flex flex-wrap items-center gap-2">
      {queues.map(({ key, label, href, count }) => {
        const active = filters.queue === key;
        return (
          <Link
            key={key}
            href={href}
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
            <span className="num text-[12px] text-muted">{count}</span>
          </Link>
        );
      })}
      {contracts && (
        <Link
          href={contracts}
          className="inline-flex min-h-9 items-center gap-1.5 px-2 text-sm font-semibold underline-offset-4 hover:underline"
        >
          <span>業務委託の契約</span>
          <span className="num text-xs">{contractCount}</span>
        </Link>
      )}
    </nav>
  );
}
