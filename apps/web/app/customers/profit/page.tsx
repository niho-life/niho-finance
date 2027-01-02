import { redirect } from "next/navigation";
import { requirePageRole } from "@/lib/authz";
import { customerUrl, type Query } from "../view";
import { profitFilter } from "./filter";

export const metadata = { title: "案件" };
export default async function ProfitPage({ searchParams }: Query) {
  await requirePageRole("dealProfit");
  const query = await searchParams;
  redirect(
    customerUrl("/customers/deals", { view: "list", ...profitFilter(query), page: query.page }),
  );
}
