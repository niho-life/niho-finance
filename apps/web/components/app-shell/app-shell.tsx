import { DEFAULT_BRAND_COLOR, DEFAULT_BRAND_NAME } from "@niho-finance/db";
import type { loadBranding } from "@/lib/branding";
import type { ReactNode } from "react";
import type { AccountNavIdentity } from "./account-nav";
import { BooksProvider } from "./books-context";
import type { NavFeatures } from "./nav-items";
import { BottomTabs } from "./bottom-tabs";
import { BrandMark } from "./brand-mark";
import { features as declarations } from "@/features";

import { SideNav } from "./side-nav";

type Branding = Awaited<ReturnType<typeof loadBranding>>;
export function Brand({
  branding: { name, logo },
  companyName,
  fiscalYearNo,
}: {
  branding: Branding;
  companyName: string | null;
  fiscalYearNo: number | null;
}) {
  const sub = [companyName, fiscalYearNo ? `第${fiscalYearNo}期` : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="flex items-center justify-center gap-2.5 pt-1.5 pb-[18px] font-extrabold lg:justify-start lg:px-2.5">
      <BrandMark logo={logo} />
      {/* The rail (768–1023px) shows the mark only; the name stays for screen readers (10 §1). */}
      <span className="sr-only min-w-0 lg:not-sr-only">
        {name}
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
  branding,
  companyName,
  fiscalYearNo,
  pendingCount = 0,
  viewer = false,
  features,
  account = null,
  signOut = false,
  children,
}: {
  branding: Branding;
  companyName: string | null;
  fiscalYearNo: number | null;
  pendingCount?: number;
  viewer?: boolean;
  features: NavFeatures;
  account?: AccountNavIdentity | null;
  signOut?: boolean;
  children: ReactNode;
}) {
  const { name, logo, color } = branding;
  const { CreateMenu, SearchLauncher } = declarations.find((feature) => feature.CreateMenu) ?? {};
  return (
    <div className="min-h-dvh md:grid md:grid-cols-[76px_minmax(0,1fr)] lg:grid-cols-[216px_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-border bg-surface-2 px-2 py-[18px] md:flex lg:px-3">
        <Brand branding={branding} companyName={companyName} fiscalYearNo={fiscalYearNo} />
        {viewer || !CreateMenu ? null : (
          <CreateMenu books={features.books !== false} variant="sidebar" />
        )}
        {viewer || !SearchLauncher ? null : <SearchLauncher />}
        <SideNav
          features={features}
          viewer={viewer}
          pendingCount={pendingCount}
          account={account}
          signOut={signOut}
        />
      </aside>
      <main className="min-w-0 px-4 pt-5 pb-[calc(96px+env(safe-area-inset-bottom))] md:px-7 md:pt-[22px] md:pb-10">
        {(name !== DEFAULT_BRAND_NAME || logo || color !== DEFAULT_BRAND_COLOR) && (
          <div className="mb-4 flex items-center gap-2 font-extrabold md:hidden">
            <BrandMark logo={logo} />
            {name}
          </div>
        )}
        <div className="mx-auto w-full max-w-[1080px]">
          <BooksProvider enabled={features.books !== false}>{children}</BooksProvider>
        </div>
      </main>
      <BottomTabs
        booksEnabled={features.books !== false}
        signOut={signOut}
        createMenu={
          CreateMenu ? <CreateMenu books={features.books !== false} variant="tab" /> : null
        }
        viewer={viewer}
        pendingCount={pendingCount}
      />
    </div>
  );
}
