import { getSaleReceiptCandidate, listDocumentPresets, todayInJapan } from "@niho-finance/db";
import { defaultReceiptProviso } from "@niho-finance/ledger";
import { notFound, redirect } from "next/navigation";
import { ReceiptStampInfo } from "@/components/documents/receipt-stamp-info";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { salesListHref } from "@/lib/sales-query";
import { listContext } from "../../../invoices/_components/list-query";
import { receiptDetailHref } from "../../receipt-links";
import { SaleReceiptForm } from "./form";

export default async function NewSaleReceiptPage({
  searchParams,
}: PageProps<"/sales/receipts/new">) {
  await authorize("accountant");
  const { entry, list: queryList } = await searchParams;
  if (typeof entry !== "string" || entry.length > 64) notFound();
  const today = todayInJapan();
  const prisma = await db();
  const [sale, presets] = await Promise.all([
    getSaleReceiptCandidate(prisma, entry, today),
    listDocumentPresets(prisma),
  ]);
  if (!sale) notFound();
  const list = listContext(queryList);
  if (sale.currentReceiptId) redirect(receiptDetailHref(sale.currentReceiptId, list));

  return (
    <>
      <PageHeader
        title="領収書を発行"
        meta={sale.description}
        back={
          list
            ? { href: salesListHref(list), label: "領収書" }
            : { href: `/entries/${entry}`, label: "取引" }
        }
        actions={sale.stampHelp ? <ReceiptStampInfo /> : null}
      />
      <section className="max-w-lg space-y-5 rounded-card border border-border bg-surface p-4 sm:p-5">
        <dl className="grid grid-cols-2 gap-4">
          <div>
            <dt className="text-sm text-muted">入金日</dt>
            <dd>{formatDate(sale.receivedOn)}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted">領収金額</dt>
            <dd className="text-lg font-bold tabular-nums">{formatYenDisplay(sale.amount)}</dd>
          </div>
        </dl>
        <SaleReceiptForm
          entry={entry}
          list={list}
          today={today}
          receivedOn={sale.receivedOn}
          recipient={sale.recipientName}
          proviso={defaultReceiptProviso(sale.description)}
          note={presets.receipt?.note ?? ""}
        />
      </section>
    </>
  );
}
