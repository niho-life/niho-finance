import {
  getInvoiceDetail,
  listOrderPayments,
  loadEntryFormOptions,
  todayInJapan,
} from "@niho-finance/db";
import { formatYenInput } from "@niho-finance/ledger";
import { notFound } from "next/navigation";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { requireBooks } from "@/lib/books-guard";
import { db } from "@/lib/data";
import { detailHref, listContext } from "../../../../invoices/_components/list-query";
import { PurchasePayableForm } from "./purchase-payable-form";

export default async function NewPurchasePayablePage({
  params,
  searchParams,
}: PageProps<"/expenses/orders/[id]/payable">) {
  await authorize("accountant");
  await requireBooks();
  const { id } = await params;
  const list = listContext((await searchParams).list);
  const prisma = await db();
  const today = todayInJapan();
  const order = await getInvoiceDetail(prisma, id, { today });
  if (!order || order.docType !== "purchase_order" || order.status !== "sent") notFound();
  const [payments, options, partner] = await Promise.all([
    listOrderPayments(prisma, id),
    loadEntryFormOptions(prisma),
    prisma.partner.findUnique({
      where: { id: order.partnerId },
      select: { defaultAccountId: true, defaultTaxCategoryCode: true, defaultSegmentId: true },
    }),
  ]);
  const remaining = order.total - payments.reduce((balance, row) => balance + row.amount, 0n);
  return (
    <>
      <PageHeader
        title="支払予定を作る"
        back={{ href: detailHref(id, list), label: `発注書 ${order.number}` }}
      />
      {remaining > 0n ? (
        <PurchasePayableForm
          id={id}
          list={list}
          partnerId={order.partnerId}
          partnerName={order.recipient.name}
          title={order.title ?? order.number}
          today={today}
          due={order.dueDate ?? today}
          amount={formatYenInput(remaining)}
          accountId={partner?.defaultAccountId ?? ""}
          taxCode={partner?.defaultTaxCategoryCode ?? "purchase_10"}
          accounts={options.accounts.filter(
            (account) => account.isActive && account.kind === "expense",
          )}
          segments={
            options.showSegments ? options.segments.filter((segment) => segment.isActive) : []
          }
          segmentId={
            partner?.defaultSegmentId ??
            options.segments.find((segment) => segment.code === "common" && segment.isActive)?.id ??
            ""
          }
          taxes={options.taxCategories.filter(
            (category) => category.isActive && category.direction !== "sales",
          )}
        />
      ) : (
        <EmptyState title="未登録の支払予定額がありません" />
      )}
    </>
  );
}
