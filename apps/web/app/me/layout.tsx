import { getDocumentApprovalTypes, hasOnboardingRequest } from "@niho-finance/db";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { BrandMark } from "@/components/app-shell/brand-mark";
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
  const prisma = await db();
  const issueRequests =
    !user.payrollOnly &&
    ((await getDocumentApprovalTypes(prisma)).length > 0 ||
      Boolean(
        await prisma.documentIssueApproval.findFirst({
          where: { OR: [{ requestedById: user.id }, { approverId: user.id }] },
          select: { id: true },
        }),
      ));
  return (
    <div className="mx-auto min-h-dvh max-w-5xl md:px-7 md:pt-6">
      <header className="border-b border-border md:rounded-t-card md:border-x md:border-t">
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <span className="flex items-center gap-2 font-semibold">
            <BrandMark /> NIHO finance
          </span>
          {user.name ? (
            <span className="min-w-0 truncate text-sm text-muted">{user.name}</span>
          ) : null}
        </div>
      </header>
      {onboarding ? null : (
        <SelfServiceNav
          payrollOnly={user.payrollOnly === true}
          hasEmployee={Boolean(user.employeeId)}
          issueRequests={issueRequests}
        />
      )}
      <main className="min-w-0 px-4 pt-5 pb-[calc(72px+env(safe-area-inset-bottom))] md:rounded-b-card md:border-x md:border-b md:border-border md:px-5 md:pb-6">
        {children}
      </main>
    </div>
  );
}
