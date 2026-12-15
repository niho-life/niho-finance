import { todayInJapan } from "@niho-finance/db";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import { PreapprovalForm } from "../controls";

export const metadata = { title: "事前申請" };

export default async function NewPreapprovalPage() {
  await selfServiceIdentity();
  if (!(await loadCompanyFeatures()).preapproval) notFound();
  return (
    <>
      <PageHeader title="事前申請" back={{ href: "/me/expenses", label: "申請" }} />
      <PreapprovalForm today={todayInJapan()} />
    </>
  );
}
