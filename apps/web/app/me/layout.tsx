import { loadBranding } from "@/lib/branding";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { ActorError } from "@/lib/actor";
import { selfServiceIdentity } from "@/lib/authz";
import { SelfServiceShell } from "./shell";
export async function generateMetadata() {
  const { name } = await loadBranding();
  return { title: { default: "本人の画面", template: `%s | ${name}` } };
}

export default async function SelfServiceLayout({ children }: { children: ReactNode }) {
  const user = await selfServiceIdentity("payroll").catch((error: unknown) => {
    if (error instanceof ActorError) redirect("/forbidden?reason=employee");
    throw error;
  });
  return <SelfServiceShell user={user}>{children}</SelfServiceShell>;
}
