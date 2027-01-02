import { isCalendarDate } from "@niho-finance/ledger";
export function profitFilter(query: Record<string, string | undefined>) {
  const month = (value?: string) => (value && isCalendarDate(value + "-01") ? value : "");
  const show = query.show ?? query.status;
  return {
    show:
      show === "all" || show === "completed" || show === "mine" || show === "before"
        ? show
        : "active",
    assigneeId: show === "mine" ? "" : (query.assigneeId ?? ""),
    q: query.q ?? "",
    from: month(query.from),
    to: month(query.to),
  };
}
