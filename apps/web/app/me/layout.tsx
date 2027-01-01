import { loadBranding } from "@/lib/branding";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { CompanyShell } from "@/components/app-shell/company-shell";
import { BrandMark } from "@/components/app-shell/brand-mark";
import { appEnv } from "@/lib/env";
import { signInMethods } from "@/lib/sign-in/config";
import { ActorError } from "@/lib/actor";
import { selfServiceIdentity } from "@/lib/authz";
import { loadSelfServiceAccess } from "@/lib/self-service";
import { selfServiceItems } from "@/components/app-shell/nav-items";
import { ownNav } from "@/lib/own/access";
import { SelfServiceNav } from "./nav";

export async function generateMetadata() {
  const { name } = await loadBranding();
  return { title: { default: "本人の画面", template: `%s | ${name}` } };
}

export default async function SelfServiceLayout({ children }: { children: ReactNode }) {
  const { name, logo } = await loadBranding();
  const user = await selfServiceIdentity("payroll").catch((error: unknown) => {
    if (error instanceof ActorError) redirect("/forbidden?reason=employee");
    throw error;
  });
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
        signOut={signInMethods(appEnv()).kind === "session"}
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
