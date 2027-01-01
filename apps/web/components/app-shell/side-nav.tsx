"use client";

import Link from "next/link";
import { SignOutButton } from "./sign-out-button";
import { AccountNavLink, type AccountNavIdentity } from "./account-nav";
import { NavIcon } from "./icons";
import { NavPendingHint } from "./nav-pending-hint";
import { useNavigationPathname } from "./use-navigation-pathname";
import {
  isActiveItem,
  isActivePath,
  itemsInUse,
  NAV_ITEMS,
  SETTINGS_NAV_ITEM,
  SELF_SERVICE_PATH,
  VIEWER_NAV_ITEMS,
  type NavFeatures,
  type NavItem,
} from "./nav-items";

/**
 * An item: an icon over a 10px label in the 76px rail (768–1023px), a 36px row from 1024px. 現在地
 * is the light grey fill, bold, in the text colour, without a shadow (10 §1, 05 §3).
 */
function NavLink({
  item,
  pathname,
  pendingCount,
}: {
  item: NavItem;
  pathname: string;
  pendingCount: number;
}) {
  const active = isActiveItem(pathname, item);
  return (
    <li
      className={
        item.railSeparator
          ? "mt-1 border-t border-border pt-1 lg:mt-0 lg:border-t-0 lg:pt-0"
          : undefined
      }
    >
      <Link
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={`relative flex min-h-11 flex-col items-center justify-center gap-1 rounded-[10px] px-0.5 py-1 text-[10px] leading-tight whitespace-nowrap lg:min-h-9 lg:flex-row lg:justify-start lg:gap-2.5 lg:px-2.5 lg:py-0 lg:text-[14px] ${
          active
            ? "bg-track font-bold text-text"
            : "font-medium text-muted hover:bg-black/[0.04] hover:text-text"
        }`}
      >
        <NavIcon name={item.key} className="size-5 lg:size-[18px]" />
        {item.label}
        {item.showCount ? (
          <span
            aria-label={`${pendingCount}件`}
            className="rounded-full bg-track px-1.5 py-0.5 text-[10px] leading-none tabular-nums text-text lg:ml-auto lg:text-[11px]"
          >
            {pendingCount}
          </span>
        ) : null}
        <NavPendingHint className="absolute right-1.5 top-1.5 lg:right-2.5 lg:top-1/2 lg:-translate-y-1/2" />
      </Link>
    </li>
  );
}

/**
 * The PC navigation of 10 §1: the ordered task items in use, then 設定 at the bottom. 閲覧 sees 帳簿 and
 * 書き出し only (23 §3.4).
 */
export function SideNav({
  viewer = false,
  features,
  pendingCount = 0,
  account = null,
  signOut = false,
}: {
  viewer?: boolean;
  features: NavFeatures;
  pendingCount?: number;
  account?: AccountNavIdentity | null;
  signOut?: boolean;
}) {
  const pathname = useNavigationPathname();
  return (
    // The inset keeps the focus ring inside the scrolling box.
    <nav
      aria-label="メイン"
      className="relative -mx-1.5 flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 py-1 [scrollbar-width:thin]"
    >
      {viewer ? (
        <ul className="flex flex-col gap-0.5">
          {VIEWER_NAV_ITEMS.map((item) => (
            <NavLink key={item.href} item={item} pathname={pathname} pendingCount={pendingCount} />
          ))}
        </ul>
      ) : (
        <>
          <ul className="flex grow flex-col gap-0.5">
            {itemsInUse(NAV_ITEMS, features).map((item) => (
              <NavLink
                key={item.href}
                item={item}
                pathname={pathname}
                pendingCount={pendingCount}
              />
            ))}
          </ul>
          <ul className="mt-3 border-t border-border pt-2">
            {account ? (
              <li>
                <AccountNavLink
                  account={account}
                  sidebar
                  active={isActivePath(pathname, SELF_SERVICE_PATH)}
                />
              </li>
            ) : null}
            {signOut ? (
              <li>
                <SignOutButton sidebar />
              </li>
            ) : null}
            <NavLink item={SETTINGS_NAV_ITEM} pathname={pathname} pendingCount={pendingCount} />
          </ul>
        </>
      )}
    </nav>
  );
}
