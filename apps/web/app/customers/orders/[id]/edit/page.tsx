import { requirePageRole } from "@/lib/authz";
import { orderFormOptions } from "@niho-finance/db";
import { day } from "../../../view";
import { orderDetail } from "../../data";
import { OrderEditor } from "../../editor";

export const metadata = { title: "受注の編集" };
export default async function Edit({ params }: PageProps<"/customers/orders/[id]/edit">) {
  await requirePageRole("dealProfit");
  const { prisma, row } = await orderDetail((await params).id);
  const { order, lines, partnerId } = row;
  return (
    <OrderEditor
      row={{ id: order.id, revision: order.revision }}
      dealId={order.dealId}
      customer={order.deal.customer.name}
      deal={order.deal.title}
      title={order.title}
      orderedOn={day(order.orderedOn)}
      dueOn={day(order.dueOn)}
      note={order.note ?? ""}
      quoteId={order.quoteId ?? undefined}
      quote={order.quote?.number}
      orderNumber={order.orderNumber ?? ""}
      amount={String(order.amount)}
      taxAmount={String(order.taxAmount)}
      pricesIncludeTax={order.pricesIncludeTax}
      options={await orderFormOptions(prisma, partnerId)}
      initial={lines.map((line) => ({
        key: "saved-" + line.id,
        kind: line.kind,
        name: line.name,
        unit: line.kind === "amount" ? (line.unit ?? "") : "",
        quantity: line.kind === "amount" ? line.quantity : "",
        unitPrice: line.kind === "amount" ? line.unitPrice : "",
        taxCategoryCode: line.kind === "amount" ? line.taxCategoryCode : "",
      }))}
    />
  );
}
