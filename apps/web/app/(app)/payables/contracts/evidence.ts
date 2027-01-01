import { todayInJapan, documentFoodRate, type getPrismaClient } from "@niho-finance/db";

/** `invoices`: the received invoices not yet booked, each with the rate of food written on it. */
import { documentTitle } from "../../documents/_components/list-query";
import { formatDate } from "@/lib/format";

export async function contractEvidence(db: ReturnType<typeof getPrismaClient>, invoices = false) {
  const rows = await db.document.findMany({
    where: {
      status: { not: "voided" },
      source: { not: "generated" },
      ...(invoices ? { payableEntryId: null, kind: "invoice_in" } : {}),
    },
    select: { id: true, originalName: true, extraction: invoices, kind: true, partnerId: true },
    orderBy: [{ uploadedAt: "desc" }, { id: "asc" }],
  });
  return rows.map(({ id, originalName, extraction, kind, partnerId }) => ({
    id,
    label: documentTitle({ originalName, kind }),
    partnerId,
    contract: kind === "contract",
    evidenceRate: documentFoodRate(extraction),
  }));
}

export async function sentOrders(db: ReturnType<typeof getPrismaClient>, partnerId: string) {
  const orders = await db.invoice.findMany({
    where: {
      docType: "purchase_order",
      sentAt: { not: null },
      pdfDocumentId: { not: null },
      status: { not: "void" },
      partner: { OR: [{ id: partnerId }, { mergedIntoId: partnerId }] },
    },
    select: { number: true, sentAt: true, sentTo: true, pdfDocumentId: true },
    orderBy: { sentAt: "desc" },
  });
  return orders.map((order) => {
    const date = todayInJapan(order.sentAt!);
    return {
      id: order.pdfDocumentId!,
      label: `発注書 ${order.number} · 送付 ${formatDate(date)}`,
      date,
      email: Boolean(order.sentTo),
    };
  });
}
