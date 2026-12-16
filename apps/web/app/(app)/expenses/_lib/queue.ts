export const EXPENSE_QUEUES = [
  { key: "recorded", label: "記録済み" },
  { key: "due", label: "支払予定" },
  { key: "overdue", label: "期日超過" },
  { key: "claims", label: "立替の未払" },
  { key: "missing-evidence", label: "証憑なし" },
  { key: "all", label: "すべて" },
] as const;

export type ExpenseQueueKey = (typeof EXPENSE_QUEUES)[number]["key"];
export type ExpenseQueuePeriod = "year" | "month" | "all";
export type ExpensePaymentMethod = "company" | "cash" | "owner" | "employee" | "unpaid" | "mixed";

export const EXPENSE_PAYMENT_METHODS: readonly { value: ExpensePaymentMethod; label: string }[] = [
  { value: "company", label: "会社の口座・カード" },
  { value: "cash", label: "現金" },
  { value: "owner", label: "役員の立替" },
  { value: "employee", label: "社員の立替" },
  { value: "unpaid", label: "未払" },
  { value: "mixed", label: "複数の支払元" },
];

export interface ExpenseQueueFilters {
  queue: ExpenseQueueKey;
  query: string;
  method: ExpensePaymentMethod | "";
  period: ExpenseQueuePeriod;
  page: number;
  partner: string;
  payments: number;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Maps bookmarks from the former expense tabs into the unified queue. */
export function legacyExpenseQueueHref(params: Record<string, unknown>): string | null {
  if (text(params.queue)) return null;
  const tab = text(params.tab);
  const legacyClaims = tab === "claims" || (!tab && Boolean(params.payments));
  if (!legacyClaims && tab !== "payables") return null;
  const query = new URLSearchParams({ queue: legacyClaims ? "claims" : "due" });
  for (const key of ["q", "partner", "page", "payments", "method", "period"]) {
    const item = text(params[key]);
    if (item) query.set(key, item);
  }
  return `/expenses?${query}`;
}

function positiveInteger(value: unknown, fallback: number, maximum: number): number {
  const parsed = Number.parseInt(text(value), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(parsed, maximum) : fallback;
}

export function expenseQueueFilters(params: Record<string, unknown>): ExpenseQueueFilters {
  const rawQueue = text(params.queue);
  const queue = EXPENSE_QUEUES.some((option) => option.key === rawQueue)
    ? (rawQueue as ExpenseQueueKey)
    : "recorded";
  const rawMethod = text(params.method);
  const method = EXPENSE_PAYMENT_METHODS.some((option) => option.value === rawMethod)
    ? (rawMethod as ExpensePaymentMethod)
    : "";
  const rawPeriod = text(params.period);
  const period = rawPeriod === "month" || rawPeriod === "all" ? rawPeriod : "year";
  const query = text(params.q).trim().slice(0, 100);
  const partner = text(params.partner).slice(0, 64);
  return {
    queue,
    query,
    method,
    period,
    page: positiveInteger(params.page, 1, 100_000),
    partner,
    payments: positiveInteger(params.payments, 20, 1_000),
  };
}

export function expenseQueueQuery(
  filters: ExpenseQueueFilters,
  overrides: Partial<Pick<ExpenseQueueFilters, "queue" | "page">> = {},
): string {
  const params = new URLSearchParams();
  const queue = overrides.queue ?? filters.queue;
  if (queue !== "recorded") params.set("queue", queue);
  if (filters.query) params.set("q", filters.query);
  if (filters.method) params.set("method", filters.method);
  if (filters.period !== "year") params.set("period", filters.period);
  if (filters.partner) params.set("partner", filters.partner);
  if (filters.payments !== 20) params.set("payments", String(filters.payments));
  const page = overrides.page ?? 1;
  if (page > 1) params.set("page", String(page));
  return params.toString();
}

/** Carries even the default queue and current page into a detail screen's back link. */
export function expenseQueueContextQuery(filters: ExpenseQueueFilters): string {
  const params = new URLSearchParams(expenseQueueQuery(filters));
  params.set("queue", filters.queue);
  if (filters.page > 1) params.set("page", String(filters.page));
  return params.toString();
}

export function expenseQueueHref(filters: ExpenseQueueFilters, queue: ExpenseQueueKey): string {
  const query = expenseQueueQuery(filters, { queue });
  return query ? `/expenses?${query}` : "/expenses";
}

export function expenseQueueUsesPeriod(queue: ExpenseQueueFilters["queue"]): boolean {
  return queue === "all" || queue === "recorded";
}

export function unfilteredExpenseQueueHref(filters: ExpenseQueueFilters): string {
  return expenseQueueHref(
    {
      ...filters,
      query: "",
      method: "",
      period: "year",
      partner: "",
    },
    filters.queue,
  );
}
