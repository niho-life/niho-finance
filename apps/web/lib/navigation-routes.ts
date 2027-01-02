import { invoiceListRedirect, receivablesListRedirect } from "./sales-query";

/**
 * Browser-facing routes from the task-oriented navigation (05 §1.2, 10 §1). The existing screens
 * stay in place for now: canonical URLs are internally rewritten to them, while old bookmarks are
 * redirected to the canonical URL. Keeping the browser URL canonical lets links and aria-current
 * describe the new navigation without duplicating the underlying screens.
 */

function target(url: URL, pathname: string): URL {
  const result = new URL(url);
  result.pathname = pathname;
  return result;
}

function setTab(url: URL, tab: string): URL {
  url.searchParams.set("tab", tab);
  return url;
}

function removeParams(url: URL, names: readonly string[]): URL {
  for (const name of names) url.searchParams.delete(name);
  return url;
}

function isDocumentSearch(url: URL): boolean {
  return ["from", "to", "amountMin", "amountMax", "partner", "kind", "q"].some((key) =>
    (url.searchParams.get(key) ?? "").trim(),
  );
}

/** The canonical destination for an old bookmark or in-app link, if it is part of the migration. */
export function legacyNavigationTarget(url: URL): URL | null {
  const path = url.pathname;

  if (path === "/actions") {
    const status = url.searchParams.get("status");
    if (status === "registered" || status === "transfer" || status === "ignored") {
      return setTab(removeParams(target(url, "/books"), ["category", "source"]), "statements");
    }
    const source = url.searchParams.get("source");
    if (
      source === "documents" &&
      ["from", "to", "amountMin", "amountMax", "partner", "kind"].some((key) =>
        (url.searchParams.get(key) ?? "").trim(),
      )
    ) {
      return setTab(removeParams(target(url, "/books"), ["category", "source"]), "evidence");
    }
  }

  if (path === "/statements") {
    const status = url.searchParams.get("status") ?? "pending";
    if (status !== "pending") return setTab(target(url, "/books"), "statements");
    const result = removeParams(target(url, "/actions"), ["status"]);
    result.searchParams.set("category", "record");
    result.searchParams.set("source", "statement");
    return result;
  }
  if (
    path === "/books" &&
    url.searchParams.get("tab") === "statements" &&
    url.searchParams.get("status") === "pending" &&
    url.searchParams.get("action") !== "import"
  ) {
    const result = removeParams(target(url, "/actions"), ["status", "tab"]);
    result.searchParams.set("category", "record");
    result.searchParams.set("source", "statement");
    return result;
  }

  if (path === "/entries") return setTab(target(url, "/books"), "transactions");
  if (path === "/entries/new") return target(url, "/record");
  if (path.startsWith("/entries/")) {
    return target(url, `/books/transactions${path.slice("/entries".length)}`);
  }

  if (path === "/documents") {
    const oldTab = url.searchParams.get("tab") ?? "inbox";
    if (oldTab === "inbox" && !isDocumentSearch(url)) {
      const result = removeParams(target(url, "/actions"), ["tab"]);
      result.searchParams.set("category", "record");
      result.searchParams.set("source", "document");
      return result;
    }
    const result = setTab(target(url, "/books"), "evidence");
    result.searchParams.set("state", oldTab === "voided" ? "voided" : "all");
    result.searchParams.delete("tab");
    result.searchParams.set("tab", "evidence");
    return result;
  }
  if (path.startsWith("/documents/")) {
    return target(url, `/books/evidence${path.slice("/documents".length)}`);
  }

  if (path === "/reports/export") return null;
  if (path === "/reports" || path.startsWith("/reports/")) {
    const report = path === "/reports" ? "balance-sheet" : path.slice("/reports/".length);
    if (report.includes("/")) return null;
    const result = setTab(target(url, "/books"), "reports");
    result.searchParams.set("report", report || "balance-sheet");
    return result;
  }

  if (path === "/invoices" || (path === "/sales" && url.searchParams.get("tab") === "invoices")) {
    return new URL(invoiceListRedirect(Object.fromEntries(url.searchParams)), url);
  }
  if (
    path === "/receivables" ||
    (path === "/sales" && url.searchParams.get("tab") === "receivables")
  ) {
    const params = Object.fromEntries(url.searchParams);
    if (path === "/sales") {
      // URLs from before /sales became a screen used a synthetic view for deposits.
      if (params.view === "statements") params.tab = "statements";
      else delete params.tab;
    }
    return new URL(receivablesListRedirect(params), url);
  }

  if (path === "/payables") return setTab(target(url, "/expenses"), "payables");
  if (path.startsWith("/payables/")) {
    return target(url, `/expenses/payables${path.slice("/payables".length)}`);
  }
  if (path === "/expenses/new") return target(url, "/expenses/claims/new");

  if (path === "/closing" && !url.searchParams.has("tab")) {
    return setTab(target(url, "/closing"), url.searchParams.has("year") ? "year-end" : "review");
  }
  if (path === "/closing" && url.searchParams.get("tab") === "monthly") {
    return setTab(target(url, "/closing"), "year-end");
  }
  if (path === "/calendar" || path.startsWith("/calendar/")) {
    return setTab(target(url, "/closing"), "deadlines");
  }

  if (path === "/imports" || path === "/imports/csv" || path === "/books/statements/imports/csv") {
    const result = target(url, "/books");
    result.searchParams.set("tab", "statements");
    result.searchParams.set("action", "import");
    if (path !== "/imports") result.searchParams.delete("wallet");
    return result;
  }
  if (path.startsWith("/imports/")) {
    return target(url, `/books/statements/imports${path.slice("/imports".length)}`);
  }

  return null;
}

/** The existing screen that serves a canonical URL; the browser keeps the canonical URL. */
export function canonicalNavigationRewrite(url: URL): URL | null {
  const path = url.pathname;

  // The dedicated statement workflow retains batch actions, split, rules and undo.
  if (path === "/actions/statements") return target(url, "/statements");

  if (path === "/record") return target(url, "/entries/new");

  if (path === "/books") {
    const tab = url.searchParams.get("tab") ?? "transactions";
    const result = target(url, "/entries");
    switch (tab) {
      case "statements":
        result.pathname = url.searchParams.get("action") === "import" ? "/imports" : "/statements";
        if (result.pathname === "/statements" && !result.searchParams.has("status")) {
          result.searchParams.set("status", "registered");
        }
        break;
      case "evidence":
        result.pathname = "/documents";
        break;
      case "reports": {
        const report = url.searchParams.get("report") ?? "balance-sheet";
        const allowed = new Set([
          "trial-balance",
          "balance-sheet",
          "income-statement",
          "monthly",
          "segments",
          "breakdown",
          "cash",
          "cashflow",
          "receipts",
          "journal",
          "ledger",
          "aging",
        ]);
        result.pathname = `/reports/${allowed.has(report) ? report : "balance-sheet"}`;
        break;
      }
      default:
        break;
    }
    removeParams(result, ["tab", "report", "state", "action"]);
    if (tab === "evidence") {
      result.searchParams.set("tab", url.searchParams.get("state") === "voided" ? "voided" : "all");
    }
    return result;
  }
  if (path.startsWith("/books/transactions/")) {
    return target(url, `/entries/${path.slice("/books/transactions/".length)}`);
  }
  if (path.startsWith("/books/evidence/")) {
    return target(url, `/documents/${path.slice("/books/evidence/".length)}`);
  }
  if (path.startsWith("/books/statements/imports/")) {
    return target(url, `/imports/${path.slice("/books/statements/imports/".length)}`);
  }

  if (path.startsWith("/payroll/bonuses/")) {
    return target(url, `/payroll/bonus${path.slice("/payroll/bonuses".length)}`);
  }
  if (path.startsWith("/sales/invoices/")) {
    return target(url, `/invoices${path.slice("/sales/invoices".length)}`);
  }
  if (path.startsWith("/sales/receivables/")) {
    return target(url, `/receivables${path.slice("/sales/receivables".length)}`);
  }

  if (path === "/expenses" && url.searchParams.get("tab") === "payables") {
    const result = target(url, "/payables");
    result.searchParams.delete("tab");
    return result;
  }
  if (path.startsWith("/expenses/payables/")) {
    return target(url, `/payables${path.slice("/expenses/payables".length)}`);
  }
  if (path === "/expenses/claims/new") return target(url, "/expenses/new");

  if (path === "/closing" && url.searchParams.get("tab") === "deadlines") {
    const result = target(url, "/calendar");
    result.searchParams.delete("tab");
    return result;
  }

  return null;
}

/** Decide whether to redirect a legacy URL or serve a canonical URL with a same-origin rewrite. */
export function resolveNavigation(
  url: URL,
  method: string,
): { legacyTarget: URL | null; internalTarget: URL | null } {
  const legacyTarget = method === "GET" || method === "HEAD" ? legacyNavigationTarget(url) : null;
  return {
    legacyTarget,
    internalTarget: legacyTarget ? null : canonicalNavigationRewrite(url),
  };
}
