import type { ReactNode } from "react";
import type { AccountNavIdentity } from "./account-nav";
import { BooksProvider } from "./books-context";
import {
  itemsInUse,
  NAV_ITEMS,
  VIEWER_NAV_ITEMS,
  SETTINGS_NAV_ITEM,
  BOTTOM_TAB_ITEMS,
  EXPORT_NAV,
  EVIDENCE_NAV,
  MORE_PATHS,
  sectionTabs,
  type NavFeatures,
} from "./nav-items";
import { isActiveItem } from "./nav-paths";
import { BottomTabs } from "./bottom-tabs";
import { BrandMark } from "./brand-mark";
import { features as declarations } from "@/features";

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
  features,
  account = null,
  signOut = false,
  children,
}: {
  companyName: string | null;
  fiscalYearNo: number | null;
  pendingCount?: number;
  viewer?: boolean;
  features: NavFeatures;
  account?: AccountNavIdentity | null;
  signOut?: boolean;
  children: ReactNode;
}) {
  const CreateMenu = declarations.find((feature) => feature.CreateMenu)?.CreateMenu;
  const SearchLauncher = declarations.find((feature) => feature.SearchLauncher)?.SearchLauncher;
  const items = itemsInUse(viewer ? VIEWER_NAV_ITEMS : NAV_ITEMS, features);
  const ownTabs = viewer ? [] : sectionTabs(features);
  const sections = ownTabs.length > 0;
  const tabs = viewer
    ? items
    : sections
      ? ownTabs
      : BOTTOM_TAB_ITEMS.flatMap((item) =>
          item.key === "reports" && features.books === false
            ? EXPORT_NAV
              ? [{ ...EXPORT_NAV, label: "書き出し" }]
              : []
            : [item],
        );
  return (
    <div className="min-h-dvh md:grid md:grid-cols-[76px_minmax(0,1fr)] lg:grid-cols-[216px_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-border bg-surface-2 px-2 py-[18px] md:flex lg:px-3">
        <Brand companyName={companyName} fiscalYearNo={fiscalYearNo} />
        {viewer || !CreateMenu ? null : (
          <CreateMenu books={features.books !== false} variant="sidebar" />
        )}
        {viewer || !SearchLauncher ? null : <SearchLauncher />}
        <SideNav
          items={items}
          settings={SETTINGS_NAV_ITEM}
          viewer={viewer}
          pendingCount={pendingCount}
          account={account}
          signOut={signOut}
        />
      </aside>
      <main className="min-w-0 px-4 pt-5 pb-[calc(96px+env(safe-area-inset-bottom))] md:px-7 md:pt-[22px] md:pb-10">
        <div className="mx-auto w-full max-w-[1080px]">
          <BooksProvider enabled={features.books !== false}>{children}</BooksProvider>
        </div>
      </main>
      <BottomTabs
        items={tabs}
        sections={sections}
        morePaths={
          sections
            ? MORE_PATHS.filter((path) => !tabs.some((item) => isActiveItem(path, item)))
            : [...MORE_PATHS, ...(!features.books && EVIDENCE_NAV ? [EVIDENCE_NAV.href] : [])]
        }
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
