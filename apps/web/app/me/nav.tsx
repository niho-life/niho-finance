"use client";

import { SignOutButton } from "@/components/app-shell/sign-out-button";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { isActiveItem, isActivePath } from "@/components/app-shell/nav-paths";
import type { selfServiceItems } from "@/components/app-shell/nav-items";
import { SectionTabLinks } from "@/components/app-shell/section-tab-links";

export function SelfServiceNav({
  items,
  inline = false,
  signOut = false,
}: {
  items: ReturnType<typeof selfServiceItems>;
  inline?: boolean;
  signOut?: boolean;
}) {
  const pathname = usePathname();

  if (items.length === 0 && !signOut) return null;
  const selected =
    items.find(({ href }) => isActivePath(pathname, href)) ??
    items.find((item) => isActiveItem(pathname, item));
  const active = selected?.href ?? "";
  const hasCustomers = items.some((item) => item.href === "/customers");
  if (inline) {
    return (
      <SectionTabLinks
        label="本人の画面"
        items={items.map((item) => ({ ...item, key: item.href }))}
        current={active}
        underline
        compact
      />
    );
  }
  return (
    <nav
      aria-label="本人の画面"
      className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:static md:border-x md:border-t-0 md:border-b"
    >
      <ul className={hasCustomers ? "flex overflow-x-auto md:px-2" : "flex md:px-2"}>
        {items.map(({ href, label }) => {
          const current = href === active;
          return (
            <li
              key={href}
              className={
                hasCustomers ? "min-w-11 flex-1 md:flex-none" : "min-w-0 flex-1 md:flex-none"
              }
            >
              <Link
                href={href}
                aria-current={current ? "page" : undefined}
                className={`block min-h-11 border-b-2 px-1 py-3 text-center text-[12px] md:px-3 md:text-sm ${current ? "border-text font-bold text-text" : "border-transparent text-muted"}`}
              >
                {label}
              </Link>
            </li>
          );
        })}
        {signOut ? (
          <li className="flex items-center max-md:[&_button]:min-h-11">
            <SignOutButton />
          </li>
        ) : null}
      </ul>
    </nav>
  );
}
