export const booksJobs = ["bank-sync", "stripe-sync", "niho-app-sync"];
export function booksJob(route: string) {
  return booksJobs.includes(route);
}

const roots = [
  "/entries",
  "/record",
  "/reports",
  "/imports",
  "/statements",
  "/closing",
  "/calendar",
  "/actions/statements",
  "/expenses/waiting",
  "/payables/match",
  "/payables/apply",
  "/invoices/apply",
  "/sales/invoices/apply",
  "/receivables/manual",
  "/payables/manual",
  "/expenses/payables/manual",
  "/settings/accounts",
  "/settings/fiscal-years",
  "/settings/tax-categories",
  "/settings/segments",
  "/settings/memo-tags",
  "/settings/entry-templates",
  "/settings/rules",
  "/settings/recurring",
  "/settings/export/package",
  "/settings/handover",
  "/api/bank",
  "/api/imports",
  "/api/statements",
  "/api/entries",
];

export function booksPath(url: URL) {
  const path = url.pathname;
  if (path === "/settings/export/download")
    return !["documents", "backup"].includes(url.searchParams.get("kind") ?? "");
  if (path === "/books")
    return url.searchParams.get("tab") !== "evidence" || url.searchParams.has("action");
  if (path.startsWith("/books/"))
    return !(path === "/books/evidence" || path.startsWith("/books/evidence/"));
  if (
    path === "/actions" &&
    (url.searchParams.get("source") === "statement" ||
      url.searchParams.get("category") === "waiting")
  )
    return true;
  if (path === "/search")
    return ["entry", "statement"].includes(url.searchParams.get("kind") ?? "");
  if (path === "/sales/receipts/new" && url.searchParams.has("entry")) return true;
  if (path === "/sales") return url.searchParams.get("tab") === "statements";
  if (path === "/setup")
    return ["opening", "accounts"].includes(url.searchParams.get("step") ?? "");
  return (
    roots.some((root) => path === root || path.startsWith(root + "/")) ||
    /^\/settings\/wallets\/[^/]+\/bank(?:\/|$)/u.test(path)
  );
}
