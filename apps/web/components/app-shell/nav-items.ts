import type { CLOSING_TABS as BookTabs } from "@/features/books-nav";
import { features } from "@/features";
import { navigation } from "@/features/destinations";
import {
  isActivePath,
  SELF_SERVICE_PATH,
  type NavItem,
  type NavFeatures,
  type MoreGroup,
  type MoreItem,
} from "./nav-paths";
export {
  isActivePath,
  isActiveItem,
  SELF_SERVICE_PATH,
  type NavFeatures,
  type NavItem,
  type MoreItem,
} from "./nav-paths";

/** Sections a company can leave out (設定 › 使う機能, 10 §4.9). */
const HOME: NavItem = { key: "home", label: "ホーム", href: "/" };
const ACTIONS: NavItem = {
  key: "statements",
  label: "要対応",
  href: "/actions",
  match: features.some((feature) => feature.actionDetails) ? ["/statements", "/documents"] : [],
  showCount: true,
};
const nav = features.flatMap((feature) => (feature.nav ? [feature.nav] : []));
const bookNav = nav.find((item) => item.tab);

export const CLOSING_TABS = (bookNav?.closingTabs ?? []) as typeof BookTabs;
export const EVIDENCE_NAV = bookNav?.evidence;
export const EXPORT_NAV = nav.find((item) => item.withoutBooks)?.withoutBooks;
export function closingTab(value: string | string[] | undefined) {
  const key = Array.isArray(value) ? value[0] : value;
  if (key === "monthly") return CLOSING_TABS[2];
  return CLOSING_TABS.find((tab) => tab.key === key) ?? CLOSING_TABS[0];
}
/** The PC navigation after the fixed 「＋ 記録する」 action, in display order. */
export const NAV_ITEMS: readonly NavItem[] = [
  ...(features.some((feature) => feature.home) ? [HOME] : []),
  ACTIONS,
  ...nav
    .flatMap((item) => item.main ?? [])
    .filter((item, i, all) => all.findIndex((other) => other.key === item.key) === i),
  ...(!bookNav && EXPORT_NAV ? [EXPORT_NAV] : []),
];
/** 設定: outside the main list, at the bottom of the navigation and last in その他. */
export const SETTINGS_NAV_ITEM: NavItem = { key: "settings", label: "設定", href: "/settings" };

/** Navigation for 閲覧 (23 §3.4). */
export const VIEWER_NAV_ITEMS: readonly NavItem[] = [
  ACTIONS,
  ...nav.flatMap((item) => item.viewer ?? []),
  { key: "export", label: "書き出し", href: "/settings/export" },
];
/** Phone tabs (10 §1): ホーム / 要対応 / ＋ / 帳簿 / その他. */
export const BOTTOM_TAB_ITEMS = [
  ...(features.some((feature) => feature.home) ? [HOME] : []),
  ACTIONS,
  ...nav.flatMap((item) => (item.tab ? [item.tab] : [])),
];

/** What each row of その他 holds. */
export const MORE_GROUPS: readonly MoreGroup[] = nav
  .flatMap((item) => (item.more ? [item.more] : []))
  .filter((item, i, all) => all.findIndex((other) => other.key === item.key) === i);
/** 設定, last in その他. */
export const MORE_SETTINGS_ITEM: MoreItem = {
  label: SETTINGS_NAV_ITEM.label,
  href: SETTINGS_NAV_ITEM.href,
  summary: "会社情報・会計期間・口座・取引先など",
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
      if (item.key === "reports") return [EVIDENCE_NAV, EXPORT_NAV].filter(Boolean) as T[];
      if (item.key === "export" && EVIDENCE_NAV) return [];
    }
    const group = nav.find((entry) => entry.resolve && entry.more?.key === item.key);
    if (group?.resolve) return group.resolve(item, features);
    return !item.feature || features[item.feature] ? [item] : [];
  });
}

/**
 * Without ホーム the phone has the first items of the sidebar as tabs, each standing for its whole
 * section; その他 leaves them out. Empty when the build has ホーム.
 */
export function sectionTabs(inUse: NavFeatures): readonly NavItem[] {
  return features.some((feature) => feature.home) ? [] : itemsInUse(NAV_ITEMS, inUse).slice(0, 3);
}

export const MORE_PATHS: readonly string[] = [
  navigation.common.more,
  ...nav.flatMap((item) => item.morePaths ?? []),
  ...(features.some((feature) => feature.search) ? [navigation.common.search] : []),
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
  ...nav.flatMap((item) => (item.personFirst ? (item.selfService ?? []) : [])),
  ...nav.flatMap((item) => (item.personFirst ? [] : (item.selfService ?? []))),
  { href: "/me/profile", label: "登録情報", enabled: true },
] as const;

export interface SelfServiceAccess {
  workflow?: boolean;
  contracts?: boolean;
  library?: boolean;
  hours?: boolean;
  customers?: boolean;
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
  customers,
  workflow,
  contracts,
  library,
  hours,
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
      (href !== navigation.customers.tasks || customers) &&
      (payrollOnly ? href === "/me/payslips" : hasEmployee || !requiresEmployee) &&
      (!requiresYearEndRequest || hasYearEndRequest) &&
      (href !== "/library" || library) &&
      (href !== "/contracts" || contracts) &&
      (href !== "/me/requests" || (workflow && !expenseRequests)) &&
      (href !== "/me/hours" || hours) &&
      (href !== "/me/attendance" || attendance) &&
      (href !== "/me/leave" || paidLeave) &&
      (href !== "/me/expenses" || expenseRequests) &&
      (href !== "/me/payslips" || payslips),
  );
}
