import { redirect } from "next/navigation";
import { parseSalesQuery, salesHref } from "@/lib/sales-query";

export default async function RecurringInvoicesPage({
  searchParams,
}: PageProps<"/invoices/recurring">) {
  redirect(
    salesHref(parseSalesQuery({ period: "all", ...(await searchParams), type: "recurring" })),
  );
}
