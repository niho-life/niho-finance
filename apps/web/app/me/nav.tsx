"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isActiveItem, isActivePath, SELF_SERVICE_ITEMS } from "@/components/app-shell/nav-items";
import { SectionTabLinks } from "@/components/app-shell/section-tabs";

export function SelfServiceNav({
  payrollOnly,
  issueRequests = false,
  hasEmployee,
  inline = false,
}: {
  payrollOnly: boolean;
  issueRequests?: boolean;
  hasEmployee: boolean;
  inline?: boolean;
}) {
  const pathname = usePathname();
  const items = SELF_SERVICE_ITEMS.filter(
    ({ href, enabled, requiresEmployee }) =>
      enabled &&
      (payrollOnly
        ? href === "/me/payslips"
        : (hasEmployee || !requiresEmployee) && (issueRequests || href !== "/me/issue-requests")),
  );
  if (items.length === 0) return null;
  const selected =
    items.find(({ href }) => isActivePath(pathname, href)) ??
    items.find((item) => isActiveItem(pathname, item));
  const active = selected?.href ?? "";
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
      <ul className="flex md:px-2">
        {items.map(({ href, label }) => {
          const current = href === active;
          return (
            <li key={href} className="flex-1 md:flex-none">
              <Link
                href={href}
                aria-current={current ? "page" : undefined}
                className={`block border-b-2 px-1 py-3 text-center text-[13px] md:px-3 md:text-sm ${current ? "border-text font-bold text-text" : "border-transparent text-muted"}`}
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
