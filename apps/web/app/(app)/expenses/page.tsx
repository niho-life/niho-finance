import { redirect } from "next/navigation";
import { features } from "@/features";
import { legacyExpenseQueueHref } from "./_lib/queue";

export const metadata = { title: "経費・支払" };

export default async function ExpensesPage(props: PageProps<"/expenses">) {
  const params = await props.searchParams;
  const legacyHref = legacyExpenseQueueHref(params);
  if (legacyHref) redirect(legacyHref);
  const documents = features.find((feature) => feature.supplierDocuments)?.supplierDocuments;
  if (documents && (params.type === "purchase-order" || params.type === "payment-notice")) {
    return <documents.SupplierDocumentsPage type={params.type} params={params} />;
  }
  const Payments = features.find((feature) => feature.PaymentsPage)?.PaymentsPage;
  if (!Payments) redirect("/sales");
  return <Payments {...props} />;
}
