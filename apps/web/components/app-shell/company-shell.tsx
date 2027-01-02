import {
  canHandleCustomers,
  canHandlePayroll,
  USER_ROLE_LABELS,
  userDisplayName,
} from "@niho-finance/db";
import type { ReactNode } from "react";
import { appEnv } from "@/lib/env";
import { signInMethods } from "@/lib/sign-in/config";
import type { CurrentUser } from "@/lib/authz";
import { loadBranding } from "@/lib/branding";
import { loadActions } from "@/lib/actions";
import { loadNavigationFeatures } from "@/lib/data";
import { loadShell } from "@/lib/shell";
import type { AccountNavIdentity } from "./account-nav";
import { ownNav } from "@/lib/own/access";
import { AppShell } from "./app-shell";

export function companyAccount(user: CurrentUser | undefined): AccountNavIdentity | null {
  if (user?.state !== "registered" || (user.role !== "owner" && user.role !== "accountant")) {
    return null;
  }
  return { name: userDisplayName(user), roleLabel: USER_ROLE_LABELS[user.role] };
}

export async function CompanyShell({
  children,
  user,
}: {
  children: ReactNode;
  user: CurrentUser | undefined;
}) {
  const { companyName, fiscalYearNo, today } = await loadShell();
  const {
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
  } = await loadNavigationFeatures();
  const viewer = !user || user.state === "unregistered" || user.role === "viewer";
  const pendingCount = user && user.state !== "unregistered" ? (await loadActions(today)).total : 0;
  return (
    <AppShell
      branding={await loadBranding()}
      companyName={companyName}
      fiscalYearNo={books ? fiscalYearNo : null}
      pendingCount={pendingCount}
      features={{
        customers: customers && !!user && user.state !== "unregistered" && canHandleCustomers(user),
        library: library && user?.state === "registered" && !user.payrollOnly,
        contracts: contracts && !!companyAccount(user),
        invoicing,
        payables,
        expenseRequests,
        openPayments,
        books,
        attendance: attendance && !viewer,
        paidLeave: paidLeave && !!companyAccount(user),
        payroll: payroll && !!user && user.state !== "unregistered" && canHandlePayroll(user),
      }}
      viewer={viewer}
      own={ownNav(user)}
      account={companyAccount(user)}
      signOut={
        !!user && user.state !== "unregistered" && signInMethods(appEnv()).kind === "session"
      }
    >
      {children}
    </AppShell>
  );
}
