import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell/app-shell";
import { ActorError } from "@/lib/actor";
import { currentUser } from "@/lib/authz";
import { loadActions, loadCompanyFeatures, loadShell, requireSetupReady } from "@/lib/data";

/** Pages inside the app frame. Without a company (setup steps 1–3) the wizard opens instead. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  await requireSetupReady();
  const shell = await loadShell();
  let user;
  try {
    user = await currentUser();
  } catch (error) {
    if (!(error instanceof ActorError)) throw error;
  }
  const viewer = !user || user.state === "unregistered" || user.role === "viewer";
  const selfService =
    user?.state === "registered" && !viewer && (await loadCompanyFeatures()).employeeSelfService;

  const pendingCount =
    !viewer || user?.state === "registered" ? (await loadActions(shell.today)).total : 0;
  return (
    <AppShell
      companyName={shell.companyName}
      fiscalYearNo={shell.fiscalYearNo}
      pendingCount={pendingCount}
      viewer={viewer}
      selfService={selfService}
    >
      {children}
    </AppShell>
  );
}
