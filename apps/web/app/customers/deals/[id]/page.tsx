import { notFound, redirect } from "next/navigation";
import { getDealProfit } from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { customerData } from "../../data";
import { ProfitDetail } from "../../profit/detail";

export const metadata = { title: "案件の収支" };
export default async function DealProfitPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePageRole("dealProfit");
  const { prisma, context } = await customerData();
  if (!context.profit) redirect("/customers/deals");
  const { id } = await params;
  const result = await getDealProfit(prisma, id);
  if (!result) notFound();
  return <ProfitDetail result={result} today={context.today} />;
}
