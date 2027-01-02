import {
  canResolveInvoiceMailAttempt,
  CARD_LINK_ERROR,
  getInvoiceDetail,
  lastPartnerMail,
  activeDocumentMailSchedule,
  customerReplyTo,
  customerMailReturns,
  readDocumentMailSchedule,
  listDocumentPresets,
  listDocumentMailAttachments,
  getReceiptPdfDataById,
  todayInJapan,
} from "@niho-finance/db";
import type { Metadata } from "next";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { db } from "@/lib/data";
import { receiptPdfFileNames } from "@/lib/pdf/receipt";
import { invoicePdfFileNames } from "@/lib/pdf/invoice";
import { detailHref, documentName, listContext } from "../../invoices/_components/list-query";
import { applyDocumentMailPreset, buildInvoiceMailDraft } from "../../invoices/_lib/mail-draft";
import { reviewedSaleIds, salesHref, salesListHref } from "@/lib/sales-query";
import { receiptDetailHref, receiptPdfHref } from "../receipt-links";
import { SendReview, type SaleMailReviewRow } from "./review";

export const metadata: Metadata = { title: "書類の送付内容を確認" };

function reviewTime(scheduledAt: Date) {
  if (scheduledAt.getTime() <= Date.now()) return "";
  return new Date(scheduledAt.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

export default async function SendReviewPage({ searchParams }: PageProps<"/sales/send">) {
  await authorize("accountant");
  const params = await searchParams;
  const ids = reviewedSaleIds(params.id);
  const list = listContext(params.list);
  const receipt = params.type === "receipt";
  const singleReceipt = receipt && ids.length === 1;
  const directDocument = !receipt && ids.length === 1 && params.detail === "1";
  const back =
    singleReceipt && ids[0]
      ? receiptDetailHref(ids[0], list)
      : directDocument && ids[0]
        ? detailHref(ids[0], list)
        : list
          ? salesListHref(list)
          : salesHref({ type: receipt ? "receipt" : "invoice", queue: "unsent" });
  const rows: SaleMailReviewRow[] = [];
  const prisma = await db();
  const replyTo = await customerReplyTo(prisma);
  const presets = ids.length ? await listDocumentPresets(prisma) : {};
  const schedules = new Map(
    await Promise.all(
      ids.map(async (id) => {
        const current = await activeDocumentMailSchedule(
          prisma,
          receipt ? { receiptId: id } : { invoiceId: id },
        );
        return [id, current ? readDocumentMailSchedule(current) : null] as const;
      }),
    ),
  );
  function reviewSchedule(id: string) {
    const row = schedules.get(id);
    if (!row || row.status !== "pending") return undefined;
    return {
      id: row.id,
      at: reviewTime(row.scheduledAt),
    };
  }
  function scheduledMail(id: string) {
    const mail = schedules.get(id)?.mail;
    return mail ? { ...mail, to: mail.to.join(", "), cc: mail.cc?.join(", ") } : null;
  }

  if (ids.length && receipt) {
    for (const id of ids) {
      const retry =
        singleReceipt && params.retry
          ? (await customerMailReturns(prisma, { receiptId: id })).find(
              (row) => row.id === params.retry,
            )
          : null;
      const row = await prisma.receipt.findUnique({
        where: { id },
        select: {
          invoice: { select: { partner: { select: { email: true, invoiceCc: true } } } },
          delivery: { select: { sentAt: true, status: true } },
        },
      });
      const detail = await getReceiptPdfDataById(prisma, id);
      const outcome =
        !detail || detail.receipt.voided
          ? ({ status: "unavailable" } as const)
          : schedules.get(id)?.status === "processing"
            ? ({ status: "processing" } as const)
            : row?.delivery?.sentAt && !retry
              ? ({ status: "already_sent" } as const)
              : row?.delivery?.status === "processing" || row?.delivery?.status === "uncertain"
                ? ({ status: "uncertain" } as const)
                : null;
      rows.push({
        id,
        receipt: true,
        retryId: retry?.id,
        schedule: reviewSchedule(id),
        label: detail
          ? `${detail.recipient.name} · 領収書 ${detail.receipt.number}`
          : "領収書が見つかりません",
        detailHref: detail ? receiptDetailHref(id, list) : null,
        ...(row ? { pdfHref: receiptPdfHref(id) } : {}),
        mail:
          detail && !outcome
            ? {
                ...applyDocumentMailPreset(
                  {
                    cc:
                      retry?.cc ??
                      (
                        row?.invoice?.partner.invoiceCc ??
                        detail.sale?.partner?.invoiceCc ??
                        []
                      ).join(", "),
                    to:
                      retry?.to ??
                      detail.receipt.recipientEmail ??
                      row?.invoice?.partner.email ??
                      (detail.sale?.partner?.isActive ? detail.sale.partner.email : null) ??
                      "",
                    subject: `領収書 ${detail.receipt.number}`,
                    text: `${detail.recipient.name}${detail.recipient.honorific === "none" ? "" : " 様"}

領収書をお送りします。

${detail.issuer.name}`,
                  },
                  presets.receipt,
                  {
                    name: detail.recipient.name,
                    contactName: detail.recipient.contactName,
                    title: detail.receipt.standalone
                      ? detail.receipt.title
                      : (detail.invoice?.title ?? detail.sale?.description ?? null),
                    number: detail.receipt.number,
                    amount: detail.receipt.amount,
                    dueDate: null,
                  },
                ),
                ...scheduledMail(id),
                filename: receiptPdfFileNames(detail).utf8FileName,
                pdfDocumentId: detail.receipt.pdfDocumentId,
                attachments: (await listDocumentMailAttachments(prisma, { receiptId: id })).map(
                  ({ id, filename }) => ({ id, filename }),
                ),
              }
            : null,
        outcome,
      });
    }
  } else if (ids.length) {
    const today = todayInJapan();
    const selected = await prisma.invoice.findMany({
      where: { id: { in: ids } },
      select: { partnerId: true },
    });
    const partnerMail = await lastPartnerMail(
      prisma,
      selected.map((p) => p.partnerId),
    );
    // Keep concurrent detail reads within the connection pool on the largest permitted selection.
    for (let index = 0; index < ids.length; index += 5) {
      const details = await Promise.all(
        ids.slice(index, index + 5).map(async (id) => ({
          id,
          detail: await getInvoiceDetail(prisma, id, { today, partnerMail }),
        })),
      );
      for (const { id, detail } of details) {
        if (!detail) {
          rows.push({
            id,
            label: "書類が見つかりません",
            detailHref: null,
            mail: null,
            outcome: { status: "unavailable" },
          });
          continue;
        }
        const missingCardLink = detail.paymentMethods?.includes("card") && !detail.cardPaymentUrl;
        const outcome = missingCardLink
          ? ({ status: "retryable", message: CARD_LINK_ERROR } as const)
          : canResolveInvoiceMailAttempt(detail)
            ? ({ status: "uncertain" } as const)
            : detail.mailAttemptStatus === "processing" ||
                schedules.get(id)?.status === "processing"
              ? ({ status: "processing" } as const)
              : detail.sentAt
                ? ({ status: "already_sent" } as const)
                : detail.status !== "issued" && !(detail.status === "paid" && reviewSchedule(id))
                  ? ({ status: "unavailable" } as const)
                  : null;
        rows.push({
          id,
          label: `${detail.recipient.name} · ${documentName(detail)}${detail.title ? ` · ${detail.title}` : ""}`,
          detailHref: missingCardLink
            ? detailHref(id, list)
            : `${detailHref(id, list)}#invoice-sending`,
          schedule: missingCardLink ? undefined : reviewSchedule(id),
          mail: outcome
            ? null
            : {
                ...buildInvoiceMailDraft(detail, presets[detail.docType]),
                ...scheduledMail(id),
                filename: invoicePdfFileNames(detail).utf8FileName,
                pdfDocumentId: detail.pdfDocumentId,
                attachments: (await listDocumentMailAttachments(prisma, { invoiceId: id })).map(
                  ({ id, filename }) => ({ id, filename }),
                ),
              },
          outcome,
        });
      }
    }
  }

  return (
    <>
      <PageHeader
        title="書類の送付内容を確認"
        back={{ href: back, label: back.startsWith("/expenses") ? "経費・支払" : "売上・請求" }}
      />
      {rows.length ? (
        <SendReview
          replyTo={replyTo}
          rows={rows}
          back={back}
          startScheduled={params.schedule === "1"}
        />
      ) : (
        <EmptyState
          title="送付する書類が選ばれていません"
          action={
            <ButtonLink href={back} size="sm">
              送付待ちを開く
            </ButtonLink>
          }
        />
      )}
    </>
  );
}
