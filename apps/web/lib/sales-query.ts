import type { SalesQueue } from "@niho-finance/db";
import type { InvoiceStatusFilter } from "@niho-finance/db";
import {
  addDays,
  dateParts,
  lastDayOfMonth,
  SALE_SEND_LIMIT,
  type CalendarDate,
} from "@niho-finance/ledger";

export const SALES_TYPES = [
  ["invoice", "請求書"],
  ["advance", "前受金"],
  ["quote", "見積書"],
  ["delivery", "納品書"],
  ["receipt", "領収書"],
  ["recurring", "定期請求"],
] as const;
export type SalesTab = (typeof SALES_TYPES)[number][0];
type Queue = SalesQueue | "active" | "paused";

const DRAFT = ["draft", "下書き"] as const;
const UNSENT = ["unsent", "送付待ち"] as const;
const ALL = ["all", "すべて"] as const;
export const SALES_QUEUES = {
  invoice: [
    DRAFT,
    UNSENT,
    ["receivable", "入金待ち"],
    ["overdue", "期日超過"],
    ["paid", "入金済み"],
    ALL,
  ],
  advance: [
    DRAFT,
    ["unsent", "未送付"],
    ["receivable", "入金待ち"],
    ["remaining", "残りあり"],
    ["paid", "済み"],
    ALL,
  ],
  quote: [DRAFT, UNSENT, ["awaiting-reply", "回答待ち"], ["ordered", "受注済み"], ALL],
  delivery: [DRAFT, UNSENT, ["awaiting-invoice", "請求待ち"], ["billed", "請求済み"], ALL],
  receipt: [UNSENT, ["sent", "送付済み"], ALL],
  recurring: [["active", "有効"], ["paused", "停止中"], ALL],
} as const satisfies Record<SalesTab, readonly (readonly [Queue, string])[]>;

export const DEFAULT_SALES_QUEUE: Record<SalesTab, Queue> = {
  invoice: "receivable",
  advance: "remaining",
  quote: "awaiting-reply",
  delivery: "awaiting-invoice",
  receipt: "all",
  recurring: "active",
};

export const SALES_PERIODS = [
  ["fiscal", "今期"],
  ["month", "今月"],
  ["previous", "前月"],
  ["all", "すべての期間"],
] as const;

export { SALE_SEND_LIMIT };

export const LEGACY_INVOICE_STATES = {
  active: "有効な書類",
  open: "未入金の書類",
  draft: "下書き",
  issued: "発行済み・送付済み",
  unsent: "未送付の書類",
  sent: "送付済み",
  paid: "入金済み",
  void: "無効",
  all: "すべての書類",
} satisfies Record<InvoiceStatusFilter, string>;

export function salesQueueUsesPeriod(queue: Queue) {
  return queue === "all" || ["paid", "ordered", "billed", "sent"].includes(queue);
}

type SalesPeriod = (typeof SALES_PERIODS)[number][0];
type SearchParams = Record<string, string | string[] | undefined>;

export interface SalesQuery {
  queue: Queue;
  type: SalesTab;
  period: SalesPeriod;
  q: string | null;
  page: number;
  partner: string | null;
  status?: InvoiceStatusFilter;
  tab?: "statements";
  target?: string;
  view?: "partial";
  registered?: string;
}

function oneOf<T extends string>(
  value: unknown,
  options: readonly (readonly [T, string])[],
  fallback: T,
): T {
  return options.find(([key]) => key === value)?.[0] ?? fallback;
}

function id(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : undefined;
}

export function parseSalesQuery(params: SearchParams): SalesQuery {
  const type = oneOf(params.type, SALES_TYPES, "invoice");
  const queue = oneOf<Queue>(
    params.queue,
    SALES_QUEUES[type],
    params.tab === "invoices" ? "all" : DEFAULT_SALES_QUEUE[type],
  );
  const q = typeof params.q === "string" ? params.q.trim() : "";
  const page =
    typeof params.page === "string" && /^\d{1,8}$/.test(params.page) ? Number(params.page) : 1;
  const status =
    typeof params.status === "string" && Object.hasOwn(LEGACY_INVOICE_STATES, params.status)
      ? (params.status as InvoiceStatusFilter)
      : undefined;
  const tab =
    type === "invoice" && queue === "receivable" && params.tab === "statements"
      ? "statements"
      : undefined;
  const target = tab ? id(params.target) : undefined;
  const view = tab && params.view === "partial" ? "partial" : undefined;
  const registered = id(params.registered);
  return {
    queue,
    type,
    period: oneOf(params.period, SALES_PERIODS, "fiscal"),
    q: q && q.length <= 100 ? q : null,
    page: Math.max(1, page),
    partner: id(params.partner) ?? null,
    ...(type !== "recurring" && queue === "all" && status ? { status } : {}),
    ...(tab ? { tab } : {}),
    ...(target ? { target } : {}),
    ...(view ? { view } : {}),
    ...(registered ? { registered } : {}),
  };
}

export function salesQuery(query: Partial<SalesQuery>): string {
  const params = new URLSearchParams();
  if (query.queue) params.set("queue", query.queue);
  if (query.type) params.set("type", query.type);
  if (query.period && query.period !== "fiscal") params.set("period", query.period);
  if (query.q) params.set("q", query.q);
  if (query.partner) params.set("partner", query.partner);
  if (query.status) params.set("status", query.status);
  if (query.tab) params.set("tab", query.tab);
  if (query.target) params.set("target", query.target);
  if (query.view) params.set("view", query.view);
  if (query.page && query.page > 1) params.set("page", String(query.page));
  if (query.registered) params.set("registered", query.registered);
  return params.toString();
}

export function salesHref(query: Partial<SalesQuery> = {}): string {
  const search = salesQuery(query);
  return search ? `/sales?${search}` : "/sales";
}

export function invoiceListRedirect(params: SearchParams): string {
  const query = parseSalesQuery({ ...params, queue: "all", period: "all" });
  // Pre-sales links defaulted to active documents and used no issue-date range.
  return salesHref({
    ...query,
    type: query.type === "recurring" ? "invoice" : query.type,
    status: query.status ?? "active",
  });
}

export function receivablesListRedirect(params: SearchParams): string {
  const queue =
    params.tab === "statements"
      ? "receivable"
      : params.status === "late"
        ? "overdue"
        : params.status === "paid"
          ? "paid"
          : "receivable";
  return salesHref(parseSalesQuery({ ...params, type: "invoice", queue, period: "all" }));
}

export function salesListHref(list: unknown): string {
  if (typeof list !== "string" || list.length > 1_000 || list.length === 0) return "/sales";
  const params = new URLSearchParams(list);
  const type = params.get("type");
  if (type === "purchase-order" || type === "payment-notice") {
    const filtered = new URLSearchParams({ type });
    for (const key of ["queue", "q", "page", "status"]) {
      const value = params.get(key);
      if (value) filtered.set(key, value.slice(0, 100));
    }
    return `/expenses?${filtered}`;
  }
  const values = Object.fromEntries(params);
  return params.has("queue") ? salesHref(parseSalesQuery(values)) : invoiceListRedirect(values);
}

function monthOf(date: CalendarDate) {
  const { year, month } = dateParts(date);
  const to = lastDayOfMonth(year, month);
  return { from: `${to.slice(0, 8)}01` as CalendarDate, to };
}

export function salesPeriod(
  period: SalesPeriod,
  today: CalendarDate,
  fiscal: { startDate: CalendarDate; endDate: CalendarDate } | null,
): { from?: CalendarDate; to?: CalendarDate } {
  switch (period) {
    case "fiscal":
      return fiscal ? { from: fiscal.startDate, to: fiscal.endDate } : {};
    case "month":
      return monthOf(today);
    case "previous":
      return monthOf(addDays(monthOf(today).from, -1));
    case "all":
      return {};
  }
}

/** Keep the order reviewed by the owner, and reject an invalid or oversized selection. */
export function reviewedSaleIds(value: unknown): string[] {
  const values = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  if (values.length === 0 || values.length > SALE_SEND_LIMIT) return [];
  const ids = values.map(id);
  return ids.every((candidate) => candidate !== undefined) ? [...new Set(ids)] : [];
}
