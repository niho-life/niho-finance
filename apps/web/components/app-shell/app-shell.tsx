import Link from "next/link";
import type { ReactNode } from "react";
import { BottomTabs } from "./bottom-tabs";
import { BrandMark } from "./brand-mark";
import { CreateMenu } from "./create-menu";
import { SearchLauncher } from "./search/search-launcher";
import { SideNav } from "./side-nav";

export function Brand({
  companyName,
  fiscalYearNo,
}: {
  companyName: string | null;
  fiscalYearNo: number | null;
}) {
  const sub = [companyName, fiscalYearNo ? `第${fiscalYearNo}期` : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="flex items-center justify-center gap-2.5 pt-1.5 pb-[18px] font-extrabold lg:justify-start lg:px-2.5">
      <BrandMark />
      {/* The rail (768–1023px) shows the mark only; the name stays for screen readers (10 §1). */}
      <span className="sr-only min-w-0 lg:not-sr-only">
        NIHO finance
        {sub ? (
          <span className="block truncate text-[11px] font-normal text-muted">{sub}</span>
        ) : null}
      </span>
    </div>
  );
}

/**
 * The app frame (10 §1): the 216px side navigation from 1024px, the 76px rail from 768px, the bottom
 * tabs on phones. `viewer`: 閲覧 sees 帳簿 and 書き出し only (23 §3.4).
 */
export function AppShell({
  companyName,
  fiscalYearNo,
  pendingCount = 0,
  viewer = false,
  selfService = false,
  children,
}: {
  companyName: string | null;
  fiscalYearNo: number | null;
  pendingCount?: number;
  viewer?: boolean;
  selfService?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="min-h-dvh md:grid md:grid-cols-[76px_minmax(0,1fr)] lg:grid-cols-[216px_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-border bg-surface-2 px-2 py-[18px] md:flex lg:px-3">
        <Brand companyName={companyName} fiscalYearNo={fiscalYearNo} />
        {viewer ? null : <CreateMenu variant="sidebar" />}
        {viewer ? null : <SearchLauncher />}
        <SideNav viewer={viewer} pendingCount={pendingCount} />
      </aside>
      <main className="min-w-0 px-4 pt-5 pb-[calc(96px+env(safe-area-inset-bottom))] md:px-7 md:pt-[22px] md:pb-10">
        <div className="mx-auto w-full max-w-[1080px]">
          {selfService ? (
            <details className="mb-2 ml-auto w-fit text-sm">
              <summary className="cursor-pointer text-muted">アカウント</summary>
              <Link className="block py-2" href="/me">
                本人の画面
              </Link>
            </details>
          ) : null}
          {children}
        </div>
      </main>
      <BottomTabs viewer={viewer} pendingCount={pendingCount} />
    </div>
  );
}
