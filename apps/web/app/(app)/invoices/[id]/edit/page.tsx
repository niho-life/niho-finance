import { documentDeal } from "@/lib/document-deals";
import {
  canReviseQuote,
  getInvoiceDetail,
  loadInvoiceDraftInput,
  loadInvoiceFormOptions,
  todayInJapan,
} from "@niho-finance/db";
import {
  copiedDocumentLines,
  defaultDueDate,
  INVOICE_DOC_TYPE_LABELS,
  isSupplierDocument,
} from "@niho-finance/ledger";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { actionReturn, withActionReturn } from "@/lib/action-center-view";
import { db, loadCompanyFeatures } from "@/lib/data";
import { InvoiceForm } from "../../_components/invoice-form";
import {
  detailHref,
  documentName,
  editInvoiceHref,
  listContext,
  listHref,
} from "../../_components/list-query";

export const metadata: Metadata = { title: "書類の編集" };

/**
 * 編集 of a draft or a quote revision (18 §8). Opening the editor does not create a draft.
 */
export default async function EditInvoicePage({
  params,
  searchParams,
}: PageProps<"/invoices/[id]/edit">) {
  const { id } = await params;
  const query = await searchParams;
  const origin = actionReturn(query.actionReturn);
  const listQuery = listContext(query.list);
  const back = detailHref(id, listQuery);
  const prisma = await db();
  const [source, approval] = await Promise.all([
    loadInvoiceDraftInput(prisma, id),
    prisma.documentIssueApproval.findUnique({ where: { invoiceId: id }, select: { status: true } }),
  ]);
  if (!source) notFound();
  if (approval?.status === "pending") redirect(withActionReturn(back, origin?.back.href));
  const revise = canReviseQuote(source);
  if (source.status !== "draft" && !revise)
    redirect(withActionReturn(`${back}${listQuery ? "&" : "?"}blocked=edit`, origin?.back.href));
  if (revise && source.revisionDraftId)
    redirect(
      withActionReturn(editInvoiceHref(source.revisionDraftId, listQuery), origin?.back.href),
    );

  const values = { ...source.values };
  if (revise) {
    const today = todayInJapan();
    values.issueDate = today;
    if (values.dueDate && values.dueDate < today) {
      values.dueDate = defaultDueDate("quote", today) ?? "";
    }
    values.sourceInvoiceId = "";
    values.lines = copiedDocumentLines(values.lines, { to: values, from: source.values });
  }
  const options = await loadInvoiceFormOptions(prisma, {
    supplier: isSupplierDocument(source.docType),
    includeIds: [values.partnerId, values.revenueAccountId, values.segmentId].filter(Boolean),
  });
  const { segments: showSegments } = await loadCompanyFeatures();
  const typeLabel = values.advance ? "請求書（前受金）" : INVOICE_DOC_TYPE_LABELS[source.docType];
  const revisionSource = revise ? source : source.revisionSource;
  const supplierDetails =
    source.docType === "payment_notice"
      ? (await getInvoiceDetail(prisma, id, { today: todayInJapan() }))?.supplierDetails
      : null;
  return (
    <>
      <PageHeader
        title={revisionSource ? "見積書の修正版を編集" : `${typeLabel}（下書き）の編集`}
        back={
          origin?.back ??
          (query.from === "list" && listQuery
            ? {
                href: listHref(listQuery),
                label: isSupplierDocument(source.docType) ? "経費・支払" : "売上・請求",
              }
            : { href: back, label: documentName({ ...source, advance: values.advance }) })
        }
      />
      <InvoiceForm
        mode={revise ? { kind: "revision", sourceId: id } : { kind: "edit", id }}
        deal={
          source.docType === "payment_notice"
            ? null
            : await documentDeal(prisma, revise ? { from: id } : { kind: "invoice", id })
        }
        revisionSource={revisionSource}
        docType={source.docType}
        options={options}
        showSegments={showSegments}
        initial={values}
        supplierDetails={supplierDetails ?? null}
        listQuery={listQuery}
        completedHref={origin?.completed}
      />
    </>
  );
}
