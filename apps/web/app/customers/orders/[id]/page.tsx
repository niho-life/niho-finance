import { requirePageRole } from "@/lib/authz";
import Link from "next/link";
import { features } from "@/features";
import { formatQuantity, formatUnitPrice, parseUnitPrice } from "@niho-finance/ledger";
import { formatAmountDisplay as yen, formatDate } from "@/lib/format";
import { PageHeader } from "@/components/ui/page-header";
import { day } from "../../view";
import { orderDetail } from "../data";
import { OrderTable } from "../table";
import { OrderActions } from "./actions";

export const metadata = { title: "受注" };
export default async function Detail({ params }: PageProps<"/customers/orders/[id]">) {
  await requirePageRole("dealProfit");
  const { row, prisma, invoicing, context } = await orderDetail((await params).id);
  const { order, progress, lines, documents, partnerId } = row;
  const delivery = progress.rows.some((r) => r.deliveryRemaining > 0n);
  const invoice = progress.rows.some((r) => r.billingRemaining > 0n);
  const customer = order.deal.customer.name;
  const options =
    invoicing && lines.length
      ? {
          partnerId,
          invoicing,
          payables: false,
          PartnerPicker: features.find((f) => f.PartnerPicker)?.PartnerPicker,
          partners: partnerId
            ? []
            : await prisma.partner.findMany({
                where: { isActive: true, mergedIntoId: null },
                select: { id: true, name: true, isActive: true },
                orderBy: { name: "asc" },
              }),
        }
      : undefined;
  const info = [
    ["受注日", formatDate(day(order.orderedOn))],
    [
      "納期",
      order.dueOn &&
      day(order.dueOn) < context.today &&
      lines.length &&
      progress.deliveryStatus !== "納品済み" ? (
        <span className="text-danger">{formatDate(day(order.dueOn))} 納期超過</span>
      ) : (
        formatDate(day(order.dueOn))
      ),
    ],
    ["注文番号", order.orderNumber],
    [
      "見積書",
      order.quote && invoicing ? (
        <Link
          className="inline-flex items-center text-primary-ink"
          href={"/invoices/" + order.quoteId}
        >
          {order.quote.number}
        </Link>
      ) : (
        order.quote?.number
      ),
    ],
    ["受注額", yen(order.amount) + " 円"],
    ["消費税", yen(order.taxAmount) + " 円"],
    ["納品", progress.deliveryStatus],
    ["請求", progress.billingStatus],
    ["メモ", order.note],
  ] as const;
  return (
    <div className="grid min-w-0 gap-5 break-words [&_button]:min-h-11 max-md:[&_a]:min-h-11">
      <PageHeader
        title={order.title}
        back={{ href: "/customers/orders", label: "受注" }}
        actions={
          <OrderActions
            order={{
              id: order.id,
              revision: order.revision,
              dealId: order.dealId,
              customer,
              amount: yen(order.amount),
            }}
            delivery={delivery}
            invoice={invoice}
            preferInvoice={!delivery || progress.rows.some((r) => r.pending > 0n)}
            options={options}
            canDelete={!documents.length}
          />
        }
      />
      <Link href={"/customers/deals/" + order.dealId}>
        {customer} {order.deal.title}
      </Link>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {info.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted text-sm">{label}</dt>
            <dd>{value || "—"}</dd>
          </div>
        ))}
      </dl>
      {lines.length > 0 && (
        <>
          <h2 className="font-bold">明細</h2>
          <OrderTable
            labels={[
              "品名",
              "単価（円）",
              "受注",
              "納品済み",
              "請求済み",
              "請求の残り",
              "金額（円）",
            ]}
            numeric={[1, 2, 3, 4, 5, 6]}
            rows={lines.map((line) => {
              const r = progress.rows.find((r) => r.line.id === line.id);
              const quantity = (n: bigint) => formatQuantity(n) + (r?.line.unit ?? "");
              return {
                id: line.id,
                cells: r
                  ? [
                      line.name,
                      formatUnitPrice(parseUnitPrice(r.line.unitPrice)!),
                      quantity(r.ordered),
                      quantity(r.delivered),
                      quantity(r.billed),
                      quantity(r.ordered - r.billed),
                      yen(BigInt(r.line.amount)),
                    ]
                  : [line.name],
              };
            })}
          />
        </>
      )}
      {invoicing && documents.length > 0 && (
        <>
          <h2 className="font-bold">納品書・請求書</h2>
          <OrderTable
            labels={["番号", "種類", "日付", "額（円）", "状態"]}
            numeric={[3]}
            rows={documents.map((doc) => ({
              id: doc.id,
              cells: [
                <Link className="inline-flex items-center" href={"/invoices/" + doc.id}>
                  {doc.status === "draft" ? "下書き" : doc.number}
                </Link>,
                doc.docType === "delivery" ? "納品書" : "請求書",
                formatDate(day(doc.issueDate)),
                yen(doc.total),
                (
                  {
                    draft: "下書き",
                    issued: "発行済み",
                    sent: "送付済み",
                    void: "無効",
                    paid: "入金済み",
                    partial: "一部入金",
                  } as Record<string, string>
                )[doc.status],
              ],
            }))}
          />
        </>
      )}
    </div>
  );
}
