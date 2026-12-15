import { redirect } from "next/navigation";
import { invoiceListRedirect } from "@/lib/sales-query";

export default async function InvoicesPage({ searchParams }: PageProps<"/invoices">) {
  redirect(invoiceListRedirect(await searchParams));
}
