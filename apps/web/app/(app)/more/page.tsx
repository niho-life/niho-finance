import { canHandleCustomers } from "@niho-finance/db";
import { features } from "@/features";
import { payrollVisibility } from "@/lib/authz";
import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { SignOutButton, moreRow } from "@/components/app-shell/sign-out-button";
import { ownNav } from "@/lib/own/access";
import { AccountNavLink } from "@/components/app-shell/account-nav";
import { companyAccount } from "@/components/app-shell/company-shell";
import {
  itemsInUse,
  MORE_GROUPS,
  EVIDENCE_NAV,
  MORE_SETTINGS_ITEM,
  sectionTabs,
  type MoreItem,
} from "@/components/app-shell/nav-items";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { appEnv } from "@/lib/env";
import { canSignOut, signInMethods } from "@/lib/sign-in/config";
import { currentUser } from "@/lib/authz";
import { loadNavigationFeatures } from "@/lib/data";

export const metadata: Metadata = { title: "その他" };

/** A row: the section on the left, what it holds on the right. */
function MoreRow({ item }: { item: MoreItem }) {
  return (
    <li>
      <Link href={item.href} className={moreRow}>
        {/* The name stays on one line; the summary gives way on narrow phones. */}
        <span className="shrink-0 font-bold whitespace-nowrap">{item.label}</span>
        <span className="ml-auto min-w-0 truncate text-right text-[12px] text-muted">
          {item.summary}
        </span>
        <span aria-hidden="true" className="text-muted-2">
          ›
        </span>
      </Link>
    </li>
  );
}

/**
 * その他 (10 §1): on phones, the search and the sections the bottom tabs leave out, in the groups of
 * the side navigation (`MORE_GROUPS`), with 設定 and, for sessions, ログアウト last.
 */
export default async function MorePage() {
  const [
    { payrollDetail },
    {
      customers,
      contracts,
      library,
      invoicing,
      payroll,
      attendance,
      paidLeave,
      books,
      payables,
      expenseRequests,
      openPayments,
    },
  ] = await Promise.all([payrollVisibility(), loadNavigationFeatures()]);
  const user = await currentUser();
  const account = companyAccount(user);
  const inUse = {
    customers: customers && user.state !== "unregistered" && canHandleCustomers(user),
    library: library && user?.state === "registered" && !user.payrollOnly,
    contracts: contracts && !!account,
    invoicing,
    payables,
    expenseRequests,
    openPayments,
    books,
    attendance,
    paidLeave: paidLeave && !!account,
    payroll: payroll && payrollDetail,
  };
  const tabs = new Set(sectionTabs(inUse).map(({ href }) => href));
  const groups = itemsInUse(MORE_GROUPS, inUse).filter(
    ({ items }) => !items.every(({ href }) => tabs.has(href)),
  );
  return (
    <>
      <PageHeader title="その他" />
      {/* 全体検索の入口 on phones (10 §7.1): a GET form, usable without JavaScript. */}
      {features.some((feature) => feature.search) && (
        <Form action="/search" role="search" className="mb-4 flex items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[12px] font-bold text-muted">検索</span>
            <input
              name="q"
              type="search"
              maxLength={100}
              placeholder="摘要・金額・取引先・請求番号"
              enterKeyHint="search"
              className="control"
            />
          </label>
          <Button type="submit">検索</Button>
        </Form>
      )}
      <div className="flex flex-col gap-5">
        {groups.map((group) => {
          const headingId = `more-group-${group.key}`;
          return (
            <div key={group.key}>
              <h2 id={headingId} className="px-1 pb-1 text-[12px] font-medium text-muted">
                {group.label}
              </h2>
              <ul aria-labelledby={headingId}>
                {group.items.map((item) => (
                  <MoreRow key={item.href} item={item} />
                ))}
              </ul>
            </div>
          );
        })}
        <ul className="mt-3">
          {account ? (
            <li>
              <AccountNavLink account={account} />
            </li>
          ) : null}
          {!books && EVIDENCE_NAV && <MoreRow item={{ ...EVIDENCE_NAV, summary: "" }} />}
          <MoreRow
            item={
              books
                ? MORE_SETTINGS_ITEM
                : {
                    ...MORE_SETTINGS_ITEM,
                    summary: features.some((feature) => feature.settings)
                      ? "会社情報・口座・取引先など"
                      : "会社情報・利用者など",
                  }
            }
          />
          {ownNav(user).map((item) => (
            <MoreRow key={item.href} item={{ ...item, summary: "" }} />
          ))}
          {canSignOut(signInMethods(appEnv())) ? (
            <li>
              <SignOutButton placement="more" />
            </li>
          ) : null}
        </ul>
      </div>
    </>
  );
}
