import { redirect } from "next/navigation";
import { listDealProfit } from "@niho-finance/db";
import { isCalendarDate } from "@niho-finance/ledger";
import { requirePageRole } from "@/lib/authz";
import { customerData } from "../data";
import { type Query } from "../view";
import { ProfitList } from "./list";

export const metadata = { title: "案件の粗利" };
export default async function ProfitPage({ searchParams }: Query) {
  await requirePageRole("dealProfit");
  const { prisma, context } = await customerData();
  if (!context.profit) redirect("/customers/deals");
  const query = await searchParams;
  const month = (value?: string) => (value && isCalendarDate(value + "-01") ? value : "");
  const filter = {
    status: query.status === "all" || query.status === "completed" ? query.status : "open",
    assigneeId: query.assigneeId ?? "",
    q: query.q ?? "",
    from: month(query.from),
    to: month(query.to),
  };
  const result = await listDealProfit(prisma, filter);
  return <ProfitList context={context} result={result} filter={filter} page={query.page} />;
}
