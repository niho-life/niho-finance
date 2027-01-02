import { booksJobs } from "../lib/books-jobs";
import type { CompanyFeatureKey } from "@niho-finance/db";

interface Entrances {
  nav?: string;
  more?: string[];
  personal?: string;
  settings?: string;
  tabs?: string[];
  // 件数があるときと選択中は残るため、空の一覧で検査する。
  queues?: string[];
  actions?: string[];
  // 押して開くメニューの中。最初の HTML には出ない。
  menus?: string[];
  createMenu?: string[];
  personalActions?: string[];
  jobs?: string[];
  // 保存済みの画面や処理の途中の記録から戻るリンクの出発点。
  retained?: Record<string, string[]>;
}

// 作成メニューは共通の記録・証憑だけ。検索は既存の記録と検索条件を保持する。
// 支払予定・期日超過・立替の未払は件数があれば残る。公開済みの給与明細も残る。
export const featureEntrances: Record<CompanyFeatureKey, Entrances> = {
  books: {
    nav: "/books",
    createMenu: ["/record?type=expense", "/record?type=income", "/record?type=transfer"],
    more: [
      "/closing?tab=review",
      "/closing?tab=deadlines",
      "/closing?tab=year-end",
      "/closing?tab=filing",
    ],
    actions: [
      "/settings/accounts",
      "/books?tab=statements&action=import",
      "/imports",
      "/settings/fiscal-years",
      "/settings/segments",
      "/settings/rules",
      "/settings/recurring",
      "/settings/export/package",
      "/settings/tax-categories",
      "/settings/memo-tags",
      "/settings/entry-templates",
    ],
    jobs: booksJobs,
  },
  hours: { tabs: ["/customers/hours"], personal: "/me/hours" },
  dealProfit: {
    tabs: ["/customers/orders"],
    menus: ["/customers/profit/unassigned", "/customers/profit/export"],
  },
  customers: {
    nav: "/customers",
    more: ["/customers"],
    personal: "/customers",
    settings: "/customers/stages",
  },
  invoicing: {
    nav: "/sales",
    more: ["/sales?queue=all", "/sales?queue=receivable"],
    actions: ["/invoices/settings"],
    menus: ["/invoices/new", "/sales/receipts/new"],
    // 入金待ち・検索結果・書類の詳細からの復帰。
    retained: {
      "/sales": ["/sales", "/invoices", "/receivables"],
      "/sales?queue=all": ["/sales", "/invoices", "/receivables", "/search"],
      "/sales?queue=receivable": [
        "/sales",
        "/invoices",
        "/receivables",
        "/reports/aging",
        "/closing",
      ],
      "/invoices/settings": ["/sales"],
      "/invoices/new": ["/sales", "/invoices", "/expenses"],
      "/sales/receipts/new": ["/sales", "/entries"],
    },
    // calendar の定期請求は切で停止。document-mail は予約済みの送信を続ける。
    jobs: ["calendar", "document-mail"],
  },
  payables: {
    queues: ["/expenses?queue=due", "/expenses?queue=overdue"],
    actions: ["/payables/new"],
    tabs: ["/expenses?type=purchase-order", "/expenses?type=payment-notice", "/payables/contracts"],
    // 登録済みの証憑・支払予定・契約や、直接開いた書類のタブ。
    retained: {
      "/payables/new": ["/documents", "/expenses/payables"],
      "/payables/contracts": ["/expenses/payables/contracts"],
    },
  },
  expenseRequests: {
    personal: "/me/expenses",
    queues: ["/expenses?queue=claims"],
    settings: "/settings/expense-items",
    actions: ["/me/expenses/new"],
    personalActions: ["/me/expenses?new=1"],
    // 提出済みの申請の詳細から戻るリンクと承認済みの事前申請からの引き継ぎ。
    retained: {
      "/me/expenses": ["/me/expenses/", "/me/payment-requests/", "/me/preapprovals/"],
      "/me/expenses?new=1": ["/me/preapprovals/"],
    },
  },
  contracts: {
    nav: "/contracts",
    more: ["/contracts"],
    personal: "/contracts",
    actions: ["/contracts/new"],
  },
  workflow: {
    personal: "/me/requests",
    settings: "/settings/request-forms",
    retained: { "/me/requests": ["/me/requests", "/me/expenses"] },
  },
  library: { nav: "/library", more: ["/library"], personal: "/library" },
  calendar: {},
  ai: {},
  preapproval: { settings: "/settings/requests", personalActions: ["/me/preapprovals/new"] },
  paidLeave: {
    nav: "/leave",
    more: ["/leave"],
    personal: "/me/leave",
    retained: { "/leave": ["/leave/"], "/me/leave": ["/me/leave/"] },
  },
  attendance: {
    nav: "/attendance",
    more: ["/attendance"],
    personal: "/me/attendance",
    retained: { "/attendance": ["/attendance/"], "/me/attendance": ["/me/attendance/"] },
  },
  payroll: {
    nav: "/payroll",
    more: ["/payroll"],
    tabs: ["/payroll/employees", "/payroll/annual", "/payroll/settings"],
    // 仕訳、月次の差額、納付予定と計画の参照、給与内の戻り先。
    retained: {
      "/payroll": ["/payroll/", "/entries/", "/closing", "/reports/"],
      "/payroll/employees": ["/payroll/employees/"],
      "/payroll/annual": ["/payroll/"],
      "/payroll/settings": ["/payroll/", "/reports/"],
    },
  },
  planning: { tabs: ["/reports/cashflow?view=plan", "/reports/cashflow?view=budget"] },
  // notifications のチャット送信分だけが対象。
  chatNotifications: { settings: "/settings/chat", jobs: ["notifications"] },
  // 月次確認の中の操作で、専用の URL はない。
  monthlyAdjustments: {},
  // integration-responses は切でも保存期限を過ぎた応答を消去する。
  externalApi: { settings: "/settings/integrations", jobs: ["integration-responses", "webhooks"] },
};

export function entranceUrls({
  nav,
  more,
  personal,
  settings,
  tabs,
  actions,
  menus,
  personalActions,
}: Entrances) {
  return new Set(
    [
      nav,
      ...(more ?? []),
      personal,
      settings,
      ...(tabs ?? []),
      ...(actions ?? []),
      ...(menus ?? []),
      ...(personalActions ?? []),
    ].filter((href): href is string => !!href),
  );
}

const base = "https://example.invalid";

export function matchesEntrance(href: string, entrance: string) {
  const target = new URL(href, base);
  const expected = new URL(entrance, base);
  if (entrance === "/books" && target.searchParams.get("tab") === "evidence") return false;
  if (target.origin !== expected.origin || target.pathname !== expected.pathname) return false;
  if (!expected.search) return !target.search && !target.hash;
  return [...expected.searchParams].every(([key, value]) => target.searchParams.get(key) === value);
}

export function retainedLink(row: Entrances, entrance: string, path: string) {
  return (
    row.retained?.[entrance]?.some((prefix) =>
      prefix.endsWith("/")
        ? path.startsWith(prefix)
        : path === prefix || path.startsWith(prefix + "/"),
    ) ?? false
  );
}

export function pageLinks(html: string) {
  const links = new Set<string>();
  // Next.js の先読み、スクリプト中のデータ、フォームの送信先を除く。
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, "");
  for (const match of markup.matchAll(/<a\b[^>]*?\shref=(?:"([^"]*)"|'([^']*)')/giu)) {
    const href = (match[1] ?? match[2] ?? "").replaceAll("&amp;", "&");
    if (href.startsWith("/") && !href.startsWith("//")) links.add(href);
  }
  return links;
}
