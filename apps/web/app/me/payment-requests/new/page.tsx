import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { PaymentInvoiceUpload } from "../forms";

export const metadata = { title: "支払依頼" };

export default async function NewPaymentRequestPage() {
  const user = await selfServiceIdentity();
  if (user.role !== "employee") redirect("/me/expenses");
  return (
    <>
      <PageHeader title="支払依頼" back={{ href: "/me/expenses", label: "申請" }} />
      <PaymentInvoiceUpload />
    </>
  );
}
