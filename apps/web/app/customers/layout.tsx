import { EraseNotice } from "./erase";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { SelfServiceShell } from "@/app/me/shell";
import { requirePageRole, selfServiceIdentity } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";

export default async function CustomersLayout({ children }: { children: ReactNode }) {
  if (!(await loadCompanyFeatures()).customers) redirect("/");
  await requirePageRole("customers");
  return (
    <SelfServiceShell user={await selfServiceIdentity()}>
      <div className="min-w-0 [overflow-wrap:anywhere] max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11 max-md:[&_select]:min-h-11 max-md:[&_input:not([type=checkbox])]:min-h-11 max-md:[&_textarea]:min-h-11 [&_input]:min-w-0 [&_select]:min-w-0 [&_input]:max-w-full [&_select]:max-w-full">
        <EraseNotice>{children}</EraseNotice>
      </div>
    </SelfServiceShell>
  );
}
