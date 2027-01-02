"use client";

import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { NavIcon, type NavIconName } from "./icons";
import { SignOutButton } from "./sign-out-button";
import { NavPendingHint } from "./nav-pending-hint";
import { isActiveItem, isActivePath, type NavItem } from "./nav-paths";
import { useNavigationPathname } from "./use-navigation-pathname";

interface TabItem {
  key: NavIconName | "more" | "link";
  label: string;
  href: string;
}

const MORE_TAB: TabItem = { key: "more", label: "その他", href: "/more" };

/** 現在地: the icon sits on the light grey pill of the side navigation, the label is bold (10 §1). */
function Tab({ item, active, count }: { item: TabItem; active: boolean; count?: number }) {
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={`group relative flex min-h-12 flex-col items-center justify-center gap-0.5 text-[10px] ${
        active ? "font-bold text-text" : "font-medium text-muted"
      }`}
    >
      <span
        className={`flex h-7 w-12 items-center justify-center rounded-full ${
          active ? "bg-track" : "group-hover:bg-black/[0.04]"
        }`}
      >
        <NavIcon name={item.key} className="size-[22px]" />
      </span>
      {item.label}
      {count !== undefined ? (
        <span className="absolute right-2 top-0.5 min-w-4 rounded-full bg-primary px-1 text-[9px] leading-4 text-white">
          {count}
          <span className="sr-only">件</span>
        </span>
      ) : null}
      <NavPendingHint className="absolute left-1.5 top-1.5" />
    </Link>
  );
}

const BAR =
  "fixed inset-x-0 bottom-0 z-40 grid border-t border-border bg-surface px-1.5 pt-1.5 pb-[calc(8px+env(safe-area-inset-bottom))] md:hidden";

/** 閲覧 on phones (23 §3.4). */
function ViewerTabs({
  items,
  booksEnabled,
  pathname,
  pendingCount,
  signOut,
}: {
  items: readonly NavItem[];
  booksEnabled: boolean;
  pathname: string;
  pendingCount: number;
  signOut: boolean;
}) {
  const columns = booksEnabled
    ? signOut
      ? "grid-cols-5"
      : "grid-cols-4"
    : signOut
      ? "grid-cols-4"
      : "grid-cols-3";
  return (
    <nav aria-label="メイン" className={`${BAR} ${columns}`}>
      {items.map((item) => (
        <Tab
          key={item.key}
          item={item}
          active={booksEnabled ? isActivePath(pathname, item.href) : isActiveItem(pathname, item)}
          {...(item.showCount ? { count: pendingCount } : {})}
        />
      ))}
      {signOut ? <SignOutButton placement="tab" /> : null}
    </nav>
  );
}

/**
 * Phone navigation under 768px: ホーム / 要対応 / ＋ / 帳簿 / その他. その他 is current on its
 * own sections, `/search` and `/more` (`isMorePath`, 10 §1).
 */
export function BottomTabs({
  items,
  sections = false,
  morePaths,
  booksEnabled = true,
  createMenu,
  viewer = false,
  signOut = false,
  pendingCount = 0,
}: {
  items: readonly NavItem[];
  /** Each tab is current on its whole section, not only on its own path. */
  sections?: boolean;
  morePaths: readonly string[];
  booksEnabled?: boolean;
  createMenu: ReactNode;
  viewer?: boolean;
  signOut?: boolean;
  pendingCount?: number;
}) {
  const pathname = useNavigationPathname();
  if (viewer)
    return (
      <ViewerTabs
        items={items}
        booksEnabled={booksEnabled}
        signOut={signOut}
        pathname={pathname}
        pendingCount={pendingCount}
      />
    );
  const columns =
    items.length === 3 && createMenu
      ? "grid-cols-5"
      : items.length === 3
        ? "grid-cols-4"
        : items.length === 2
          ? "grid-cols-3"
          : "grid-cols-2";
  return (
    <nav aria-label="メイン" className={`${BAR} ${columns}`}>
      {items.map((item) => (
        <Fragment key={item.href}>
          <Tab
            item={item}
            active={sections ? isActiveItem(pathname, item) : isActivePath(pathname, item.href)}
            {...(item.showCount ? { count: pendingCount } : {})}
          />
          {item.showCount ? createMenu : null}
        </Fragment>
      ))}
      <Tab item={MORE_TAB} active={morePaths.some((path) => isActivePath(pathname, path))} />
    </nav>
  );
}
