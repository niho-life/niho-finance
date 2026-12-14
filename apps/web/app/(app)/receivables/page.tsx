import { redirect } from "next/navigation";
import { receivablesListRedirect } from "@/lib/sales-query";

export default async function ReceivablesPage({ searchParams }: PageProps<"/receivables">) {
  redirect(receivablesListRedirect(await searchParams));
}
