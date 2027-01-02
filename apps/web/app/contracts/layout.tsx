import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { SelfServiceShell } from "@/app/me/shell";
import { selfServiceIdentity } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";

export default async function ContractsLayout({ children }: { children: ReactNode }) {
  if (!(await loadCompanyFeatures()).contracts) redirect("/");
  return <SelfServiceShell user={await selfServiceIdentity()}>{children}</SelfServiceShell>;
}
