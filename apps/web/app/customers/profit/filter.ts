import { isCalendarDate } from "@niho-finance/ledger";
export function profitFilter(query: Record<string, string | undefined>) {
  const month = (value?: string) => (value && isCalendarDate(value + "-01") ? value : "");
  return {
    status: query.status === "all" || query.status === "completed" ? query.status : "open",
    assigneeId: query.assigneeId ?? "",
    q: query.q ?? "",
    from: month(query.from),
    to: month(query.to),
  };
}
