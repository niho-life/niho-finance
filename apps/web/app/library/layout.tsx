import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { SelfServiceShell } from "@/app/me/shell";
import { CompanyShell } from "@/components/app-shell/company-shell";
import { selfServiceIdentity } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";

export default async function LibraryLayout({ children }: { children: ReactNode }) {
  if (!(await loadCompanyFeatures()).library) redirect("/");
  const user = await selfServiceIdentity("library");
  return user.role === "viewer" ? (
    <CompanyShell user={user}>{children}</CompanyShell>
  ) : (
    <SelfServiceShell user={user}>{children}</SelfServiceShell>
  );
}
