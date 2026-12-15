import Link from "next/link";
import { SELF_SERVICE_PATH } from "./nav-items";

export interface AccountNavIdentity {
  name: string;
  roleLabel: string;
}

export function AccountNavLink({
  account,
  sidebar = false,
  active = false,
}: {
  account: AccountNavIdentity;
  sidebar?: boolean;
  active?: boolean;
}) {
  const initial = Array.from(account.name.trim())[0]?.toUpperCase();
  return (
    <Link
      href={SELF_SERVICE_PATH}
      aria-label={`${account.name}（${account.roleLabel}） 本人の画面`}
      aria-current={active ? "page" : undefined}
      className={
        sidebar
          ? `flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-[10px] px-1 py-1.5 text-muted hover:bg-black/[0.04] hover:text-text lg:flex-row lg:justify-start lg:gap-2.5 lg:px-2.5 ${active ? "bg-track font-bold text-text" : ""}`
          : "flex min-h-12 items-center gap-3 border-b border-border px-1 py-2 hover:bg-black/[0.02]"
      }
    >
      <span
        aria-hidden="true"
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-track text-xs font-bold text-text"
      >
        {initial}
      </span>
      {sidebar ? <span className="text-[10px] leading-tight lg:hidden">本人</span> : null}
      <span className={sidebar ? "hidden min-w-0 flex-1 lg:block" : "min-w-0 flex-1"}>
        <span className="block truncate text-sm font-semibold">{account.name}</span>
        <span className="block text-xs text-muted">{account.roleLabel}</span>
      </span>
      {sidebar ? null : (
        <span aria-hidden="true" className="text-muted-2">
          ›
        </span>
      )}
    </Link>
  );
}
