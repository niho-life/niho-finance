import { hasOnboardingRequest } from "@niho-finance/db";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { ActorError } from "@/lib/actor";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { SelfServiceNav } from "./nav";

export const metadata = { title: "本人の画面" };

export default async function SelfServiceLayout({ children }: { children: ReactNode }) {
  const user = await selfServiceIdentity("payroll").catch((error: unknown) => {
    if (error instanceof ActorError) redirect("/forbidden?reason=employee");
    throw error;
  });
  const onboarding = !user.payrollOnly && (await hasOnboardingRequest(await db(), user.id));
  return (
    <div className="min-h-dvh">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3">
          <span className="font-semibold">本人の画面</span>
          {user.name ? (
            <span className="hidden text-sm text-muted md:block">{user.name}</span>
          ) : null}
        </div>
      </header>
      {onboarding ? null : <SelfServiceNav payrollOnly={user.payrollOnly === true} />}
      <main className="mx-auto w-full max-w-3xl px-4 pt-5 pb-[calc(72px+env(safe-area-inset-bottom))]">
        {children}
      </main>
    </div>
  );
}
