import { requirePageRole } from "@/lib/authz";
import { getDealProfit, orderFormOptions } from "@niho-finance/db";
import { notFound } from "next/navigation";

import { orderData } from "../../../../orders/data";
import { OrderEditor } from "../../../../orders/editor";
export const metadata = { title: "受注の追加" };
export default async function NewOrder({
  params,
  searchParams,
}: PageProps<"/customers/deals/[id]/orders/new">) {
  await requirePageRole("dealProfit");
  const { prisma, context, invoicing } = await orderData();
  const { id } = await params;
  const { quote } = await searchParams;
  const result = await getDealProfit(prisma, id);
  if (!result) notFound();
  const source =
    invoicing && quote && result.quotes.some((q) => q.id === quote) && typeof quote === "string"
      ? await prisma.invoice.findUnique({ where: { id: quote } })
      : null;
  if (quote && !source) notFound();
  const initial =
    source && Array.isArray(source.lines)
      ? source.lines.map((line, index) => {
          const stored = line as unknown as {
            kind?: "amount" | "text";
            name: string;
            unit?: string;
            quantity?: string;
            unitPrice?: string;
            taxCategoryCode?: string;
          };
          return {
            key: "quote-" + index,
            quantity: "",
            unitPrice: "",
            taxCategoryCode: "",
            ...stored,
            unit: stored.unit ?? "",
          };
        })
      : [
          {
            key: "first",
            kind: "amount" as const,
            name: "",
            unit: "",
            quantity: "1",
            unitPrice: "",
            taxCategoryCode: "sales_10",
          },
        ];
  return (
    <OrderEditor
      dealId={id}
      customer={result.deal.customer.name}
      deal={result.deal.title}
      title={source?.title ?? result.deal.title}
      orderedOn={context.today}
      dueOn=""
      note=""
      orderNumber=""
      quoteId={source?.id}
      quote={source?.number}
      pricesIncludeTax={source?.pricesIncludeTax ?? false}
      options={await orderFormOptions(prisma, result.partnerId)}
      initial={initial}
    />
  );
}
