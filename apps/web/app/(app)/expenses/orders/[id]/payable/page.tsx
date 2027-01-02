import { notFound } from "next/navigation";
import { features } from "@/features";

export default function PurchasePayablePage(props: PageProps<"/expenses/orders/[id]/payable">) {
  const Page = features.find((feature) => feature.supplierDocuments)?.supplierDocuments
    ?.NewPurchasePayablePage;
  if (!Page) notFound();
  return <Page {...props} />;
}
