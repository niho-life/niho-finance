import type { NavIconName } from "./icons";

/** Sections a company can leave out (設定 › 使う機能, 10 §4.9). */
export type NavFeature = "invoicing" | "payroll";
export type NavFeatures = Readonly<
  Record<NavFeature, boolean> & { attendance: boolean; paidLeave?: boolean; books?: boolean }
>;

export interface NavItem {
  key: NavIconName;
  label: string;
  href: string;
  /** Other paths where this item is the current one (legacy paths redirect to the new URL). */
  match?: readonly string[];
  /** Show the number of items that still need action. Only 要対応 uses this. */
  showCount?: boolean;
  /** A thin separator before this item on the narrow PC rail. */
  railSeparator?: boolean;
  /** Shown only while the company uses the feature (and, for 給与, the user handles it). */
  feature?: NavFeature;
}

export type NavGroupKey = "sales" | "expenses" | "payroll" | "closing";

/** A row of その他 on phones: the section and what it holds, in one line. */
export interface MoreItem {
  label: string;
  href: string;
  summary: string;
}

export interface MoreGroup {
  key: NavGroupKey;
  label: string;
  items: readonly MoreItem[];
  feature?: NavFeature;
}

const HOME: NavItem = { key: "home", label: "ホーム", href: "/" };
const ACTIONS: NavItem = {
  key: "statements",
  label: "要対応",
  href: "/actions",
  match: ["/statements", "/documents"],
  showCount: true,
};
const SALES: NavItem = {
  key: "invoices",
  label: "売上・請求",
  href: "/sales",
  match: ["/invoices", "/receivables"],
  railSeparator: true,
  feature: "invoicing",
};
const EXPENSES: NavItem = {
  key: "expenses",
  label: "経費・支払",
  href: "/expenses",
  match: ["/payables"],
};
const PAYROLL: NavItem = { key: "payroll", label: "給与", href: "/payroll", feature: "payroll" };
export const BOOKS: NavItem = {
  key: "reports",
  label: "帳簿",
  href: "/books",
  match: ["/entries", "/reports", "/imports"],
  railSeparator: true,
};
const CLOSING: NavItem = {
  key: "closing",
  label: "月次・決算",
  href: "/closing",
  match: ["/calendar"],
  railSeparator: true,
};

export const EVIDENCE_NAV: NavItem = {
  key: "documents",
  label: "証憑",
  href: "/books?tab=evidence",
  match: ["/documents"],
  railSeparator: true,
};

export const EXPORT_NAV: NavItem = {
  key: "export",
  label: "仕訳の書き出し",
  href: "/export",
};

export const CLOSING_TABS = [
  { key: "review", label: "月次確認", href: "/closing?tab=review", summary: "締める前の確認" },
  { key: "deadlines", label: "期限", href: "/closing?tab=deadlines", summary: "申告・届出・納付" },
  { key: "year-end", label: "決算", href: "/closing?tab=year-end", summary: "決算整理と締め" },
  { key: "filing", label: "申告", href: "/closing?tab=filing", summary: "検算と転記" },
] as const;

export function closingTab(value: string | string[] | undefined) {
  const key = Array.isArray(value) ? value[0] : value;
  if (key === "monthly") return CLOSING_TABS[2];
  return CLOSING_TABS.find((tab) => tab.key === key) ?? CLOSING_TABS[0];
}

/** The PC navigation after the fixed 「＋ 記録する」 action, in display order. */
export const NAV_ITEMS: readonly NavItem[] = [
  HOME,
  ACTIONS,
  SALES,
  EXPENSES,
  PAYROLL,
  BOOKS,
  CLOSING,
];

/** 設定: outside the main list, at the bottom of the navigation and last in その他. */
export const SETTINGS_NAV_ITEM: NavItem = { key: "settings", label: "設定", href: "/settings" };

/** Navigation for 閲覧 (23 §3.4). */
export const VIEWER_NAV_ITEMS: readonly NavItem[] = [
  ACTIONS,
  { ...BOOKS, href: "/books?tab=reports" },
  { key: "closing", label: "固定資産台帳", href: "/closing/assets" },
  { key: "export", label: "書き出し", href: "/settings/export" },
];

/** Phone tabs (10 §1): ホーム / 要対応 / ＋ / 帳簿 / その他. */
export const BOTTOM_TAB_ITEMS = [HOME, ACTIONS, BOOKS] as const;

/** What each row of その他 holds. */
export const MORE_GROUPS: readonly MoreGroup[] = [
  {
    key: "sales",
    feature: "invoicing",
    label: "売上・請求",
    items: [
      { label: "請求書・見積書", href: "/sales?queue=all", summary: "書類の作成と送付" },
      { label: "入金待ち", href: "/sales?queue=receivable", summary: "請求の入金状況" },
    ],
  },
  {
    key: "expenses",
    label: "経費・支払",
    items: [{ label: "経費・支払", href: "/expenses", summary: "経費の記録と支払" }],
  },
  {
    key: "payroll",
    feature: "payroll",
    label: "給与",
    items: [{ label: "給与", href: "/payroll", summary: "給与の記録と支払" }],
  },
  {
    key: "closing",
    label: "月次・決算",
    items: CLOSING_TABS,
  },
];

/** 設定, last in その他. */
export const MORE_SETTINGS_ITEM: MoreItem = {
  label: SETTINGS_NAV_ITEM.label,
  href: SETTINGS_NAV_ITEM.href,
  summary: "事業所・会計期間・口座・取引先など",
};

/** The items of what is in use, in their fixed order. */
export function itemsInUse<T extends NavItem | MoreGroup>(
  items: readonly T[],
  features: NavFeatures,
): readonly T[] {
  return items.flatMap((item) => {
    if (features.books === false) {
      if (item.key === "closing") return [];
      if (item.key === "statements") return [{ ...item, match: [] }];
      if (item.key === "reports") return [EVIDENCE_NAV as T, EXPORT_NAV as T];
      if (item.key === "export") return [];
    }
    if (item.feature === "payroll") {
      const { attendance, payroll, paidLeave } = features;
      if (!attendance && !payroll && !paidLeave) return [];
      const label = attendance
        ? payroll
          ? "勤怠・給与"
          : "勤怠"
        : payroll
          ? paidLeave
            ? "給与・休暇"
            : "給与"
          : "休暇";
      const paths = [
        attendance && "/attendance",
        payroll && "/payroll",
        paidLeave && "/leave",
        !payroll && "/employees",
      ].filter((path): path is string => !!path);
      const [href, ...match] = paths;
      const summary = [
        attendance && "勤務の確認",
        paidLeave && "休暇の付与と取得",
        payroll && "給与の記録と支払",
      ]
        .filter(Boolean)
        .join("、");
      return [
        {
          ...item,
          label,
          ...("items" in item ? { items: [{ label, href, summary }] } : { href, match }),
        },
      ];
    }
    return !item.feature || features[item.feature] ? [item] : [];
  });
}

export function isActivePath(pathname: string, href: string): boolean {
  const path = href.split("?", 1)[0];
  return path === "/" ? pathname === "/" : pathname === path || pathname.startsWith(`${path}/`);
}

/** The item is the current one: its own path or one of `match`. */
export function isActiveItem(pathname: string, item: { href: string; match?: readonly string[] }) {
  return [item.href, ...(item.match ?? [])].some((path) => isActivePath(pathname, path));
}

/** その他 itself, search, and every section it lists. */
export const SELF_SERVICE_PATH = "/me";

const MORE_PATHS: readonly string[] = [
  "/more",
  "/attendance",
  "/leave",
  "/employees",
  "/search",
  SELF_SERVICE_PATH,
  ...MORE_GROUPS.flatMap((group) => group.items.map((item) => item.href)),
  MORE_SETTINGS_ITEM.href,
];

/** The phone tab その他 is current on its sections, `/search` and `/more`. */
export function isMorePath(pathname: string): boolean {
  return MORE_PATHS.some((path) => isActivePath(pathname, path));
}

/** Turn on each item with the PR that publishes its actual self-service page. */
export const SELF_SERVICE_ITEMS: readonly {
  href: string;
  label: string;
  enabled: boolean;
  match?: readonly string[];
  requiresEmployee?: boolean;
  requiresYearEndRequest?: boolean;
}[] = [
  { href: "/me/attendance", label: "勤怠", enabled: true },
  { href: "/me/leave", label: "休暇", enabled: true },
  {
    href: "/me/expenses",
    label: "申請",
    enabled: true,
    match: ["/me/payment-requests", "/me/issue-requests"],
  },
  { href: "/me/payslips", label: "給与明細", enabled: true, requiresEmployee: true },
  {
    href: "/me/year-end",
    label: "年末調整",
    enabled: true,
    requiresEmployee: true,
    requiresYearEndRequest: true,
  },
  { href: "/me/profile", label: "登録情報", enabled: true },
] as const;

export interface SelfServiceAccess {
  payrollOnly: boolean;
  hasEmployee: boolean;
  /** 打刻の対象か、承認する修正の申請がある。 */
  attendance: boolean;
  paidLeave?: boolean;
  hasYearEndRequest: boolean;
  /** 経費の申請 is in use (10 §4.9). */
  expenseRequests: boolean;
  /** 給与 is in use, or a payslip has been published to this person. */
  payslips: boolean;
}

export function selfServiceItems({
  payrollOnly,
  hasEmployee,
  attendance,
  paidLeave,
  hasYearEndRequest,
  expenseRequests,
  payslips,
}: SelfServiceAccess) {
  return SELF_SERVICE_ITEMS.filter(
    ({ href, enabled, requiresEmployee, requiresYearEndRequest }) =>
      enabled &&
      (payrollOnly ? href === "/me/payslips" : hasEmployee || !requiresEmployee) &&
      (!requiresYearEndRequest || hasYearEndRequest) &&
      (href !== "/me/attendance" || attendance) &&
      (href !== "/me/leave" || paidLeave) &&
      (href !== "/me/expenses" || expenseRequests) &&
      (href !== "/me/payslips" || payslips),
  );
}
