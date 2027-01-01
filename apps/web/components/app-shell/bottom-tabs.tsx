"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { NavIcon, type NavIconName } from "./icons";
import { SignOutButton } from "./sign-out-button";
import { NavPendingHint } from "./nav-pending-hint";
import {
  EXPORT_NAV,
  itemsInUse,
  isActiveItem,
  EVIDENCE_NAV,
  BOTTOM_TAB_ITEMS,
  isActivePath,
  isMorePath,
  VIEWER_NAV_ITEMS,
} from "./nav-items";
import { useNavigationPathname } from "./use-navigation-pathname";

interface TabItem {
  key: NavIconName | "more";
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
  booksEnabled,
  pathname,
  pendingCount,
  signOut,
}: {
  booksEnabled: boolean;
  pathname: string;
  pendingCount: number;
  signOut: boolean;
}) {
  const items = itemsInUse(VIEWER_NAV_ITEMS, {
    books: booksEnabled,
    invoicing: false,
    payroll: false,
    attendance: false,
  });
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
  booksEnabled = true,
  createMenu,
  viewer = false,
  signOut = false,
  pendingCount = 0,
}: {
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
        booksEnabled={booksEnabled}
        signOut={signOut}
        pathname={pathname}
        pendingCount={pendingCount}
      />
    );
  const [home, actions, ledger] = BOTTOM_TAB_ITEMS;
  const books = booksEnabled ? ledger : { ...EXPORT_NAV, label: "書き出し" };
  return (
    <nav aria-label="メイン" className={`${BAR} grid-cols-5`}>
      <Tab item={home} active={isActivePath(pathname, home.href)} />
      <Tab item={actions} active={isActivePath(pathname, actions.href)} count={pendingCount} />
      {createMenu}
      <Tab item={books} active={isActivePath(pathname, books.href)} />
      <Tab
        item={MORE_TAB}
        active={isMorePath(pathname) || (!booksEnabled && isActiveItem(pathname, EVIDENCE_NAV))}
      />
    </nav>
  );
}
