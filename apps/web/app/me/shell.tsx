import { loadBranding } from "@/lib/branding";
import type { ReactNode } from "react";

import { CompanyShell } from "@/components/app-shell/company-shell";
import { BrandMark } from "@/components/app-shell/brand-mark";
import { appEnv } from "@/lib/env";
import { canSignOut, signInMethods } from "@/lib/sign-in/config";

import type { selfServiceIdentity } from "@/lib/authz";
import { loadSelfServiceAccess } from "@/lib/self-service";
import { selfServiceItems } from "@/components/app-shell/nav-items";
import { ownNav } from "@/lib/own/access";
import { SelfServiceNav } from "./nav";

export async function SelfServiceShell({
  user,
  children,
}: {
  user: Awaited<ReturnType<typeof selfServiceIdentity>>;
  children: ReactNode;
}) {
  const { name, logo } = await loadBranding();
  if (user.role === "owner" || user.role === "accountant") {
    return <CompanyShell user={user}>{children}</CompanyShell>;
  }
  return (
    <div className="mx-auto min-h-dvh max-w-5xl md:px-7 md:pt-6">
      <header className="border-b border-border md:rounded-t-card md:border-x md:border-t">
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <span className="flex items-center gap-2 font-semibold">
            <BrandMark logo={logo} /> {name}
          </span>
          {user.name ? (
            <span className="min-w-0 truncate text-sm text-muted">{user.name}</span>
          ) : null}
        </div>
      </header>
      <SelfServiceNav
        signOut={canSignOut(signInMethods(appEnv()))}
        items={[
          ...selfServiceItems(
            await loadSelfServiceAccess(user.employeeId, user.payrollOnly === true),
          ),
          ...ownNav(user).map((item) => ({ ...item, enabled: true })),
        ]}
      />
      <main className="min-w-0 px-4 pt-5 pb-[calc(72px+env(safe-area-inset-bottom))] md:rounded-b-card md:border-x md:border-b md:border-border md:px-5 md:pb-6">
        {children}
      </main>
    </div>
  );
}
