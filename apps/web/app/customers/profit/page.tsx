import { redirect } from "next/navigation";
import { listDealProfit } from "@niho-finance/db";
import { profitFilter } from "./filter";
import { loadCompanyFeatures } from "@/lib/data";
import { requirePageRole } from "@/lib/authz";
import { customerData } from "../data";
import { type Query } from "../view";
import { ProfitList } from "./list";

export const metadata = { title: "案件の粗利" };
export default async function ProfitPage({ searchParams }: Query) {
  await requirePageRole("dealProfit");
  const { prisma, context } = await customerData();
  if (!context.profit) redirect("/customers/deals");
  const { invoicing, books, payables } = await loadCompanyFeatures();
  const query = await searchParams;
  const filter = profitFilter(query);
  const result = await listDealProfit(prisma, filter);
  return (
    <ProfitList
      canAttach={invoicing || books || payables}
      context={context}
      result={result}
      filter={filter}
      page={query.page}
    />
  );
}
