import Form from "next/form";
import Link from "next/link";
import { AutoSubmitSelect } from "@/components/ui/auto-submit-select";
import { Button } from "@/components/ui/button";
import {
  EXPENSE_PAYMENT_METHODS,
  expenseQueueQuery,
  type ExpenseQueueFilters,
} from "../_lib/queue";

export function ExpenseQueueFilter({
  filters,
  partnerName,
}: {
  filters: ExpenseQueueFilters;
  partnerName: string | null;
}) {
  const filtered = Boolean(
    filters.query || filters.method || filters.period !== "year" || filters.partner,
  );
  return (
    <Form action="/expenses" role="search" aria-label="経費・支払の絞り込み" className="mb-4">
      <input type="hidden" name="queue" value={filters.queue} />
      <input type="hidden" name="page" value="1" />
      {filters.partner ? <input type="hidden" name="partner" value={filters.partner} /> : null}
      {filters.payments !== 20 ? (
        <input type="hidden" name="payments" value={filters.payments} />
      ) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_200px_130px]">
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-[12px] font-bold text-muted">検索</span>
          <input
            name="q"
            type="search"
            defaultValue={filters.query}
            maxLength={100}
            placeholder="支払先・科目・メモ"
            className="control"
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-[12px] font-bold text-muted">支払方法</span>
          <AutoSubmitSelect name="method" defaultValue={filters.method}>
            <option value="">すべての支払方法</option>
            {EXPENSE_PAYMENT_METHODS.map((method) => (
              <option key={method.value} value={method.value}>
                {method.label}
              </option>
            ))}
          </AutoSubmitSelect>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-[12px] font-bold text-muted">期間</span>
          <AutoSubmitSelect name="period" defaultValue={filters.period}>
            <option value="year">今期</option>
            <option value="month">今月</option>
            <option value="all">すべて</option>
          </AutoSubmitSelect>
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm">
          絞り込む
        </Button>
        {partnerName ? <span className="text-[13px] text-muted">支払先: {partnerName}</span> : null}
        {filtered ? (
          <Link
            href={(() => {
              const query = expenseQueueQuery({
                ...filters,
                query: "",
                method: "",
                period: "year",
                partner: "",
                page: 1,
              });
              return query ? `/expenses?${query}` : "/expenses";
            })()}
            className="text-[13px] font-bold text-muted underline underline-offset-4 hover:text-text"
          >
            絞り込みを外す
          </Link>
        ) : null}
      </div>
    </Form>
  );
}
