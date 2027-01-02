import type { NavIconName } from "./icons";
import { navigation } from "../../features/destinations";
export type NavFeature = "invoicing" | "payroll" | "customers" | "contracts" | "library";
export type NavFeatures = Readonly<
  Record<Exclude<NavFeature, "customers" | "contracts" | "library">, boolean> & {
    customers?: boolean;
    contracts?: boolean;
    library?: boolean;
  } & {
    attendance: boolean;
    paidLeave?: boolean;
    books?: boolean;
    payables?: boolean;
    expenseRequests?: boolean;
    openPayments?: boolean;
  }
>;

export interface NavItem {
  key: NavIconName | "link";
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

export type NavGroupKey =
  "sales" | "customers" | "expenses" | "payroll" | "closing" | "contracts" | "library";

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

export function isActivePath(pathname: string, href: string): boolean {
  const path = href.split("?", 1)[0];
  return path === "/" ? pathname === "/" : pathname === path || pathname.startsWith(`${path}/`);
}

/** The item is the current one: its own path or one of `match`. */
export function isActiveItem(pathname: string, item: { href: string; match?: readonly string[] }) {
  return [item.href, ...(item.match ?? [])].some((path) => isActivePath(pathname, path));
}

/** その他 itself, search, and every section it lists. */
export const SELF_SERVICE_PATH = navigation.common.selfService;
