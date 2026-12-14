import { canResolveInvoiceMailAttempt, getInvoiceDetail, todayInJapan } from "@niho-finance/db";
import type { Metadata } from "next";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { invoicePdfFileNames } from "@/lib/pdf/invoice";
import { detailHref, documentName, listContext } from "../../invoices/_components/list-query";
import { buildInvoiceMailDraft } from "../../invoices/_lib/mail-draft";
import { reviewedSaleIds, salesHref, salesListHref } from "@/lib/sales-query";
import { SendReview, type SaleMailReviewRow } from "./review";

export const metadata: Metadata = { title: "書類の送付内容を確認" };

export default async function SendReviewPage({ searchParams }: PageProps<"/sales/send">) {
  const params = await searchParams;
  const ids = reviewedSaleIds(params.id);
  const list = listContext(params.list);
  const back = list ? salesListHref(list) : salesHref({ queue: "unsent" });
  const rows: SaleMailReviewRow[] = [];

  if (ids.length) {
    const prisma = await db();
    const today = todayInJapan();
    // Keep concurrent detail reads within the connection pool on the largest permitted selection.
    for (let index = 0; index < ids.length; index += 5) {
      const details = await Promise.all(
        ids.slice(index, index + 5).map(async (id) => ({
          id,
          detail: await getInvoiceDetail(prisma, id, { today }),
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
        const outcome = canResolveInvoiceMailAttempt(detail)
          ? ({ status: "uncertain" } as const)
          : detail.mailAttemptStatus === "processing"
            ? ({ status: "processing" } as const)
            : detail.sentAt
              ? ({ status: "already_sent" } as const)
              : detail.status !== "issued"
                ? ({ status: "unavailable" } as const)
                : null;
        rows.push({
          id,
          label: `${detail.recipient.name} · ${documentName(detail)}${detail.title ? ` · ${detail.title}` : ""}`,
          detailHref: `${detailHref(id, list)}#invoice-sending`,
          mail: outcome
            ? null
            : {
                ...buildInvoiceMailDraft(detail),
                filename: invoicePdfFileNames(detail).utf8FileName,
                pdfDocumentId: detail.pdfDocumentId,
              },
          outcome,
        });
      }
    }
  }

  return (
    <>
      <PageHeader title="書類の送付内容を確認" back={{ href: back, label: "売上・請求" }} />
      {rows.length ? (
        <SendReview rows={rows} back={back} />
      ) : (
        <EmptyState
          title="送付する書類を選んでください"
          description="一度に選べる書類は 50 件までです"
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
