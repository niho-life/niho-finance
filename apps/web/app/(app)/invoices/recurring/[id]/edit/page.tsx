import { documentDeal } from "@/lib/document-deals";
import {
  loadRecurringInvoiceFormOptions,
  RECURRING_DUE_DAYS,
  todayInJapan,
} from "@niho-finance/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { invoiceSenderReady } from "@/lib/mail";
import { RecurringInvoiceForm } from "../../_components/recurring-invoice-form";

export const metadata: Metadata = { title: "定期請求の編集" };

/**
 * 定期請求の編集 (18 §14.5): the template and the rule. The drafts and invoices made before keep
 * what they were made with.
 */
export default async function EditRecurringInvoicePage({
  params,
}: PageProps<"/invoices/recurring/[id]/edit">) {
  const { id } = await params;
  const prisma = await db();
  const today = todayInJapan();
  const form = await loadRecurringInvoiceFormOptions(prisma, { today, id });
  const { segments: showSegments } = await loadCompanyFeatures();
  if (!form?.recurringInvoice) notFound();
  return (
    <>
      <PageHeader
        title={`${form.recurringInvoice.name} の編集`}
        back={{ href: `/invoices/recurring/${id}`, label: form.recurringInvoice.name }}
      />
      <RecurringInvoiceForm
        mode={{ kind: "edit", id }}
        deal={await documentDeal(prisma, { kind: "recurring", id })}
        options={form.options}
        senderReady={await invoiceSenderReady()}
        approvalRequired={form.approvalRequired}
        showSegments={showSegments}
        initial={form.values}
        today={today}
        dueWindowDays={RECURRING_DUE_DAYS}
      />
    </>
  );
}
