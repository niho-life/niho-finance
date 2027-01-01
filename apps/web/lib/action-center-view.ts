import type { ActionCategory, ActionItem } from "@niho-finance/db";

export type ActionFilter = "all" | ActionCategory | "waiting";

export interface ActionQuery {
  category: ActionFilter;
  q: string;
  source: "statement" | "document" | "";
  wallet: string;
  page: number;
  item: string;
  next: string;
}

const CATEGORIES: readonly ActionFilter[] = [
  "all",
  "record",
  "sales",
  "payment",
  "deadline",
  "waiting",
];

export function actionQuery(params: Record<string, string | string[] | undefined>): ActionQuery {
  const get = (name: string) => {
    const value = params[name];
    return (Array.isArray(value) ? value[0] : value) ?? "";
  };
  const rawCategory = get("category");
  const category =
    CATEGORIES.find((item) => item === rawCategory) ??
    (get("tab") === "waiting" ? "waiting" : get("tab") === "record" ? "record" : "all");
  const rawSource = get("source");
  const source =
    rawSource === "documents" || rawSource === "document"
      ? "document"
      : rawSource === "statement" || rawSource === "statements" || get("tab") === "record"
        ? "statement"
        : "";
  return {
    category,
    q: get("q").trim().slice(0, 200),
    source,
    wallet: get("wallet").slice(0, 64),
    page: Math.max(1, Number.parseInt(get("page"), 10) || 1),
    item: get("item").slice(0, 160),
    next: get("next").slice(0, 160),
  };
}

export function actionHref(query: Partial<ActionQuery> = {}) {
  const params = new URLSearchParams();
  if (query.category && query.category !== "all") params.set("category", query.category);
  if (query.source) params.set("source", query.source);
  if (query.wallet) params.set("wallet", query.wallet);
  if (query.q) params.set("q", query.q);
  if (query.page && query.page > 1) params.set("page", String(query.page));
  if (query.item) params.set("item", query.item);
  if (query.next) params.set("next", query.next);
  return params.size ? `/actions?${params}` : "/actions";
}

function searchText(value: string) {
  return value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLocaleLowerCase("ja");
}

export function selectedActionIndex(items: readonly ActionItem[], query: ActionQuery) {
  const selected = query.item ? items.findIndex((item) => item.key === query.item) : -1;
  return selected < 0 && query.next ? items.findIndex((item) => item.key === query.next) : selected;
}

export function filterActionItems(items: readonly ActionItem[], query: ActionQuery) {
  const search = searchText(query.q);
  const digits = /^[\d,\s¥￥円+−-]+$/u.test(search) ? search.replace(/\D/gu, "") : "";
  const amount = digits.length ? BigInt(digits) : null;
  return items.filter(
    (item) =>
      (query.category === "all" ||
        query.category === "waiting" ||
        item.category === query.category) &&
      (!query.wallet || item.walletId === query.wallet) &&
      (query.source !== "statement" ||
        Boolean(item.statementId ?? (item.kind === "deposit" && item.walletId))) &&
      (query.source !== "document" || Boolean(item.documentId)) &&
      (!search ||
        (amount !== null
          ? item.amount === amount || item.amount === -amount
          : [
              item.title,
              item.partner,
              item.detail,
              item.foreignAmount
                ? `${item.foreignAmount.currency} ${item.foreignAmount.amount}`
                : null,
              ...(item.evidence ?? []).flatMap((candidate) => [
                candidate.title,
                candidate.partner,
                candidate.foreignAmount
                  ? `${candidate.foreignAmount.currency} ${candidate.foreignAmount.amount}`
                  : null,
              ]),
            ].some((value) => value && searchText(value).includes(search)))),
  );
}

/** A return to the filtered action list, including the current row and its neighbor. */
export function actionReturn(value: string | string[] | undefined) {
  if (typeof value !== "string" || !/^\/actions(?:\?|$)/u.test(value)) return null;
  const query = actionQuery(
    Object.fromEntries(new URLSearchParams(value.slice("/actions?".length))),
  );
  return {
    back: { href: actionHref(query), label: "要対応" },
    completed: actionHref({ ...query, item: query.next, next: "" }),
  };
}

/** Carry a canonical action URL in application links, including ones with an existing fragment. */
export function withActionReturn(href: string, backHref: string | undefined) {
  if (!backHref) return href;
  const [path, fragment] = href.split("#", 2);
  return `${path}${path?.includes("?") ? "&" : "?"}${new URLSearchParams({ actionReturn: backHref })}${fragment === undefined ? "" : "#" + fragment}`;
}

export function actionWorkHref(href: string, query: ActionQuery) {
  // Only destinations that understand the return context receive it.
  return /^\/(?:(?:sales\/)?invoices\/recurring\/[\w-]+|payroll\/bonus(?:es)?\/[\w-]+|payables\/contracts\/[\w-]+|record|entries\/new|(?:expenses\/)?payables\/(?!manual\/|contracts\/|transfers\/)[\w-]+|(?:sales\/)?invoices\/(?!recurring\/|apply\b)[\w-]+(?:\/edit)?|(?:documents|books\/evidence|sales\/receipts)\/[\w-]+)(?=[?#]|$)/u.test(
    href,
  )
    ? withActionReturn(href, actionHref(query))
    : href;
}
