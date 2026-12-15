import Link from "next/link";
import { formatYenDisplay } from "@/lib/format";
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
  plannedTotal,
  contractCount,
}: {
  filters: ExpenseQueueFilters;
  counts: ExpenseQueueCounts;
  plannedTotal: bigint;
  contractCount: number | null;
}) {
  const countFor = (key: (typeof EXPENSE_QUEUES)[number]["key"]): number =>
    key === "missing-evidence" ? counts.missingEvidence : counts[key];

  return (
    <nav
      aria-label="経費・支払の状態"
      className="grid grid-cols-2 gap-1 sm:grid-cols-3 xl:flex xl:flex-col"
    >
      <div className="col-span-full mb-2 border-b border-border px-3 pb-3">
        <p className="text-[12px] font-bold text-muted">支払予定の合計</p>
        <p className="num mt-1 text-[20px] font-extrabold">
          {formatYenDisplay(plannedTotal)}
          <span className="ml-1 text-[12px] font-semibold text-muted">円</span>
        </p>
      </div>
      {EXPENSE_QUEUES.map(({ key, label }) => {
        const active = filters.queue === key;
        return (
          <Link
            key={key}
            href={expenseQueueHref(filters, key)}
            aria-current={active ? "page" : undefined}
            className={`flex min-h-10 items-center justify-between gap-3 rounded-md px-3 text-[14px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
              active ? "bg-track text-text" : "text-muted hover:bg-surface-2 hover:text-text"
            }`}
          >
            <span>{label}</span>
            <span className="num text-[12px] text-muted">{countFor(key)}</span>
          </Link>
        );
      })}
      {contractCount === null ? null : (
        <Link
          href="/payables/contracts"
          className="col-span-full mt-2 flex min-h-10 items-center justify-between gap-2 border-t border-border px-3 pt-2 text-sm font-semibold text-muted hover:text-text"
        >
          <span>業務委託の契約</span>
          <span className="num text-xs">{contractCount}</span>
        </Link>
      )}
    </nav>
  );
}
