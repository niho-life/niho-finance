import { NihoAppVisibility } from "@/lib/niho-app/visibility";
import { isNihoAppEnabled } from "@/lib/niho-app/enabled";
import type { ReactNode } from "react";
import { CompanyShell } from "@/components/app-shell/company-shell";
import { currentUser, requirePageRole } from "@/lib/authz";
import { requireSetupReady } from "@/lib/shell";

/** Pages inside the app frame. Without a company (setup steps 1–3) the wizard opens instead. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  await requireSetupReady();
  await requirePageRole("viewer");
  const user = await currentUser();
  return (
    <NihoAppVisibility enabled={isNihoAppEnabled()}>
      <CompanyShell user={user}>{children}</CompanyShell>
    </NihoAppVisibility>
  );
}
