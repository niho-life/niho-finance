"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SELF_SERVICE_ITEMS } from "@/components/app-shell/nav-items";

export function SelfServiceNav({
  payrollOnly,
  issueRequests,
  hasEmployee,
}: {
  payrollOnly: boolean;
  issueRequests: boolean;
  hasEmployee: boolean;
}) {
  const pathname = usePathname();
  const items = SELF_SERVICE_ITEMS.filter(
    ({ href, enabled }) =>
      enabled &&
      (payrollOnly
        ? href === "/me/payslips"
        : (hasEmployee || (href !== "/me/payslips" && href !== "/me/year-end")) &&
          (issueRequests || href !== "/me/issue-requests")),
  );
  if (items.length === 0) return null;
  return (
    <nav
      aria-label="本人の画面"
      className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:static md:border-x md:border-t-0 md:border-b"
    >
      <ul className="flex md:px-2">
        {items.map(({ href, label }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={href} className="flex-1 md:flex-none">
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={`block border-b-2 px-1 py-3 text-center text-[13px] md:px-3 md:text-sm ${active ? "border-text font-bold text-text" : "border-transparent text-muted"}`}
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
