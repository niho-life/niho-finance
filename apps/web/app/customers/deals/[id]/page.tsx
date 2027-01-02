import { notFound, redirect } from "next/navigation";
import { features } from "@/features";
import { loadCompanyFeatures } from "@/lib/data";
import { getDealFee, getDealProfit, listDealStages } from "@niho-finance/db";
import { requirePageRole } from "@/lib/authz";
import { customerData } from "../../data";
import { OwnDetail } from "@/lib/own/detail";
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
  const { invoicing, payables, books } = await loadCompanyFeatures();
  const view = features.find((f) => f.billingView)?.billingView;
  const read = invoicing && features.find((f) => f.dealBilling)?.dealBilling;
  const [{ result, billing }, stages, fee] = await Promise.all([
    read && view
      ? read(prisma, id, view)
      : getDealProfit(prisma, id).then((result) => ({ result, billing: null })),
    listDealStages(prisma),
    getDealFee(prisma, id),
  ]);
  if (!result) notFound();
  if (!invoicing) result.quotes = [];
  const { quote } = await searchParams;
  if (typeof quote === "string" && invoicing)
    redirect("/customers/deals/" + id + "/orders/new?quote=" + encodeURIComponent(quote));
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
  const detail = (
    <ProfitDetail
      context={context}
      stages={stages}
      canAttach={invoicing || books || payables}
      canAttachCost={books || payables}
      result={result}
      billing={billing}
      fee={fee}
      today={context.today}
      documents={documents}
    />
  );
  // 個人情報を消去した顧客の案件は、金額を見るだけにする（30 §11）。
  return result.deal.customer.erased ? (
    <fieldset disabled className="min-w-0">
      {detail}
    </fieldset>
  ) : (
    <>
      {detail}
      <OwnDetail on="deal" id={id} />
    </>
  );
}
