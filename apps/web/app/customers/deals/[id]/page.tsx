import { notFound, redirect } from "next/navigation";
import { loadCompanyFeatures } from "@/lib/data";
import { getDealProfit } from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { customerData } from "../../data";
import { ProfitDetail } from "../../profit/detail";

export const metadata = { title: "案件の収支" };
export default async function DealProfitPage({
  params,
  searchParams,
}: PageProps<"/customers/deals/[id]">) {
  await requirePageRole("dealProfit");
  const { prisma, context } = await customerData();
  if (!context.profit) redirect("/customers/deals");
  const { id } = await params;
  const result = await getDealProfit(prisma, id);
  if (!result) notFound();
  const { invoicing, payables } = await loadCompanyFeatures();
  const { quote } = await searchParams;
  const quoteId = result.quotes.find(
    (q) => q.id === quote && !result.orders.some((o) => o.quoteId === quote),
  )?.id;
  const documents =
    invoicing || payables
      ? {
          invoicing,
          payables,
          partnerId: result.partnerId,
          partners: invoicing
            ? await prisma.partner.findMany({
                where: { isActive: true, mergedIntoId: null },
                select: { id: true, name: true, isActive: true },
                orderBy: { name: "asc" },
              })
            : [],
        }
      : undefined;
  return (
    <ProfitDetail result={result} today={context.today} quoteId={quoteId} documents={documents} />
  );
}
