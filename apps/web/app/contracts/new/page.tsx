import { contractChoices, todayInJapan } from "@niho-finance/db";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { ContractForm } from "../contract-form";

export const metadata: Metadata = { title: "契約を登録" };

export default async function NewContractPage() {
  const user = await selfServiceIdentity();
  if (user.role !== "owner" && user.role !== "accountant") redirect("/forbidden?reason=role");
  return (
    <>
      <PageHeader title="契約を登録" back={{ href: "/contracts", label: "契約書" }} />
      <ContractForm {...await contractChoices(await db())} today={todayInJapan()} />
    </>
  );
}
