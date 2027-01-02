import { notFound, redirect } from "next/navigation";
import { features } from "@/features";
import { loadCompanyFeatures } from "@/lib/data";
import { getDealFee, getDealProfit, listDealStages } from "@niho-finance/db";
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
  const [result, stages, fee] = await Promise.all([
    getDealProfit(prisma, id),
    listDealStages(prisma),
    getDealFee(prisma, id),
  ]);
  if (!result) notFound();
  const { invoicing, payables, books } = await loadCompanyFeatures();
  if (!invoicing) result.quotes = [];
  const { quote } = await searchParams;
  const quoteId = result.quotes.find(
    (q) => q.id === quote && !result.orders.some((o) => o.quoteId === quote),
  )?.id;
  const documents =
    invoicing || payables
      ? {
          PartnerPicker: features.find((f) => f.PartnerPicker)?.PartnerPicker,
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
  const Library = features.find((f) => f.CustomerLibrary)?.CustomerLibrary;
  const detail = (
    <ProfitDetail
      context={context}
      stages={stages}
      canAttach={invoicing || books || payables}
      canAttachCost={books || payables}
      result={result}
      fee={fee}
      today={context.today}
      quoteId={quoteId}
      documents={documents}
    >
      {Library ? <Library target={{ dealId: id }} /> : null}
    </ProfitDetail>
  );
  // 個人情報を消去した顧客の案件は、金額を見るだけにする（30 §11）。
  return result.deal.customer.erased ? (
    <fieldset disabled className="min-w-0">
      {detail}
    </fieldset>
  ) : (
    detail
  );
}
