import { addDays, addMonthsClamped, isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { formatYenDisplay } from "@/lib/format";

export function customerUrl(path: string, filters: Record<string, string | number | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters))
    if (value !== undefined && (value !== "" || (path === "/customers" && key === "assigneeId")))
      params.set(key, String(value));
  const query = params.toString();
  return query ? path + "?" + query : path;
}
export function selectDeal(
  deals: { id: string; stage: { kind: string } }[],
  requested?: string,
  taskDeal?: string | null,
) {
  const selected = requested ?? taskDeal;
  if (selected !== undefined) return deals.find((d) => d.id === selected)?.id ?? "";
  const open = deals.filter((d) => d.stage.kind === "open");
  return open.length === 1 ? open[0]!.id : "";
}
export function closed(kind: string) {
  return kind === "won" || kind === "lost";
}
export function monthKind(kind: string | null | undefined): "open" | "hold" | "won" {
  return kind === "hold" || kind === "won" ? kind : "open";
}
export function dealHref(prefix: string | undefined, deal: { id: string; customerId: string }) {
  return prefix
    ? prefix + deal.id
    : customerUrl("/customers/" + deal.customerId, { deal: deal.id });
}
export function dealMonth(kind: string, month: string | undefined, today: string) {
  return closed(kind)
    ? month && isCalendarDate(month + "-01")
      ? month
      : today.slice(0, 7)
    : undefined;
}
export function dueColor(due: string | undefined, today: string) {
  return due && due < today ? "text-danger" : "text-text";
}
/** An item of a "その他" menu: a link and a button look the same. */
export const MENU_ITEM =
  "flex min-h-11 items-center justify-start px-0! text-sm font-bold text-text! hover:bg-transparent! hover:text-primary-ink!";
export function day(date: Date | null) {
  return date?.toISOString().slice(0, 10) ?? "";
}
export function dueChoices(today: CalendarDate) {
  return [
    ["明日", addDays(today, 1)],
    ["3 日後", addDays(today, 3)],
    ["1 週間後", addDays(today, 7)],
    ["1 か月後", addMonthsClamped(today, 1)],
  ] as const;
}
export function totals(row: { count: number; totalAmount: bigint; unknownCount: number }) {
  const count = row.count + " 件";
  if (row.unknownCount === row.count) return row.count ? count + "（未定）" : count;
  return (
    count +
    " " +
    formatYenDisplay(row.totalAmount) +
    (row.unknownCount ? "（未定 " + row.unknownCount + " 件）" : "")
  );
}
export function handlerName(handler: { name: string | null; email: string } | null) {
  return handler?.name || handler?.email || "—";
}
export function pageNumber(value?: string) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= 1000000 ? n : 1;
}
export type Query = { searchParams: Promise<Record<string, string | undefined>> };
