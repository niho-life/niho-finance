import type { ReactNode } from "react";
import { CompanyShell } from "@/components/app-shell/company-shell";
import { ActorError } from "@/lib/actor";
import { currentUser } from "@/lib/authz";
import { requireSetupReady } from "@/lib/data";

/** Pages inside the app frame. Without a company (setup steps 1–3) the wizard opens instead. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  await requireSetupReady();
  const user = await currentUser().catch((error: unknown) => {
    if (!(error instanceof ActorError)) throw error;
    return undefined;
  });
  return <CompanyShell user={user}>{children}</CompanyShell>;
}
