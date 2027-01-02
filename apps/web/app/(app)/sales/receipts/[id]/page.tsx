import { OwnDetail } from "@/lib/own/detail";
import { BooksLink } from "@/components/app-shell/books-context";
import { MoreMenu } from "@/components/ui/more-menu";
import {
  canResolveReceiptMail,
  customerMailReturns,
  getReceiptPdfDataById,
  listReceiptLinkCandidates,
  receiptSaleToReverse,
  listDocumentMailAttachments,
  documentMailScheduleSummary,
} from "@niho-finance/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ButtonLink, buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { actionReturn } from "@/lib/action-center-view";
import { formatDate, formatDateTime, formatYenDisplay } from "@/lib/format";
import { salesHref, salesListHref } from "@/lib/sales-query";
import { detailHref, listContext } from "../../../invoices/_components/list-query";
import { MailReturn } from "../../../invoices/_components/mail-return";
import { MailAttachments } from "../../../invoices/_components/mail-attachments";
import {
  SaveReceiptPdfButton,
  VoidReceiptButton,
} from "../../../invoices/_components/receipt-section";
import { receiptPdfHref } from "../../receipt-links";
import { ScheduleControls } from "../../send/schedule-controls";
import { ReceiptDeliveryAction } from "./delivery-actions";
import { ReceiptLinkForm } from "./receipt-link-form";

export default async function SalesReceiptPage({
  params,
  searchParams,
}: PageProps<"/sales/receipts/[id]">) {
  await authorize("accountant");
  const { id } = await params;
  const query = await searchParams;
  const origin = actionReturn(query.actionReturn);
  const list = listContext(query.list);
  const prisma = await db();
  const row = await prisma.receipt.findUnique({
    where: { id },
    select: { delivery: true },
  });
  if (!row) notFound();
  const detail = await getReceiptPdfDataById(prisma, id);
  if (!detail) notFound();
  const { receipt } = detail;
  const { books } = await loadCompanyFeatures();
  const unlinked = books && receipt.standalone && !receipt.invoiceId && !receipt.journalEntryId;
  const [schedule, files, sendLog, linkCandidates, saleToReverse, returns, failed] =
    await Promise.all([
      documentMailScheduleSummary(prisma, { receiptId: id }),
      listDocumentMailAttachments(prisma, { receiptId: id }),
      prisma.auditLog.findFirst({
        where: { entity: "receipt", entityId: id, action: "receipt.mail.finish" },
        orderBy: { at: "desc" },
        select: { after: true },
      }),
      unlinked && !receipt.voided ? listReceiptLinkCandidates(prisma, id) : [],
      receipt.voided ? null : receiptSaleToReverse(prisma, receipt),
      customerMailReturns(prisma, { receiptId: id }),
      prisma.auditLog.findMany({
        where: { entity: "receipt", entityId: id, action: "customer_mail.failed" },
        select: { id: true, at: true },
        orderBy: { at: "asc" },
      }),
    ]);
  const sentDetails = sendLog?.after;
  const sentFiles =
    sentDetails &&
    typeof sentDetails === "object" &&
    !Array.isArray(sentDetails) &&
    Array.isArray(sentDetails.attachments)
      ? sentDetails.attachments.filter((file) => typeof file === "string")
      : [];
  const delivery = row.delivery;
  const blocked = delivery?.status === "processing" || delivery?.status === "uncertain";
  const resolvable = canResolveReceiptMail(delivery);
  const scheduleActive = schedule?.status === "pending" || schedule?.status === "processing";
  const canSend = !receipt.voided && !blocked && !delivery?.sentAt && !scheduleActive;
  const status = receipt.voided
    ? "無効"
    : resolvable
      ? "結果確認中"
      : blocked
        ? "送付処理中"
        : delivery?.sentAt
          ? "送付済み"
          : "送付待ち";
  const pdf = receiptPdfHref(id);
  const send = new URLSearchParams({ type: "receipt", id, list });
  const canSchedule = !receipt.voided && !delivery?.sentAt && (!blocked || Boolean(schedule));
  const scheduleHref = `/sales/send?${send}&schedule=1`;
  return (
    <>
      <PageHeader
        title={`領収書 ${receipt.number}`}
        meta={`${status} · ${formatDate(receipt.issueDate)} · ${detail.recipient.name}`}
        back={
          origin?.back ?? {
            href: list ? salesListHref(list) : salesHref({ type: "receipt" }),
            label: "領収書",
          }
        }
        actions={
          <>
            {canSend ? (
              <ButtonLink href={`/sales/send?${send}`} size="sm" variant="primary">
                メールで送る
              </ButtonLink>
            ) : null}
            <MoreMenu>
              <a className={buttonClass({ size: "sm" })} href={receiptPdfHref(id, true)}>
                PDF を保存
              </a>
              {canSend ? <ReceiptDeliveryAction id={id} /> : null}
              {!receipt.voided && !blocked && !scheduleActive ? (
                <VoidReceiptButton
                  reversesSale={saleToReverse !== null}
                  receipt={{
                    id,
                    number: receipt.number,
                    issueDate: receipt.issueDate,
                    amountText: formatYenDisplay(receipt.amount),
                    proviso: receipt.proviso,
                    pdfDocumentId: receipt.pdfDocumentId,
                    voidReason: receipt.voidReason,
                  }}
                />
              ) : null}
              {canSchedule && !schedule ? (
                <ScheduleControls id={id} receipt href={scheduleHref} schedule={null} />
              ) : null}
            </MoreMenu>
          </>
        }
      />
      {returns.map((notice) => (
        <MailReturn key={notice.id} notice={notice} id={id} receipt>
          {!blocked && !scheduleActive ? (
            <ButtonLink
              className="min-h-11"
              variant={notice.ccOnly ? "secondary" : "primary"}
              href={`/sales/send?${send}&retry=${notice.id}`}
            >
              宛先を直して送る
            </ButtonLink>
          ) : null}
        </MailReturn>
      ))}
      {canSchedule && schedule ? (
        <ScheduleControls id={id} receipt href={scheduleHref} schedule={schedule} />
      ) : null}
      {resolvable && delivery?.attemptKey ? (
        <div className="mb-4 flex flex-wrap gap-2">
          <ReceiptDeliveryAction id={id} attemptKey={delivery.attemptKey} />
        </div>
      ) : null}
      {!receipt.voided && !receipt.pdfDocumentId && !blocked ? (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg bg-warn-soft p-3 text-sm text-warn">
          <span>領収書の PDF がまだ証憑に保存されていません</span>
          <SaveReceiptPdfButton invoiceId={receipt.invoiceId} receiptId={id} />
        </div>
      ) : null}
      <iframe
        title={`領収書 ${receipt.number} の PDF`}
        key={receipt.voided ? "void" : "active"}
        src={pdf}
        className="h-[32rem] w-full rounded-card border border-border"
      />
      <MailAttachments
        target={{ receiptId: id }}
        files={files.map(({ id, filename, document }) => ({
          id,
          filename,
          byteSize: document.byteSize,
        }))}
        editable={!receipt.voided && !blocked}
      />
      {(books || detail.invoice) && (
        <section className="mt-6 space-y-3">
          <h2 className="font-bold">関連する取引・書類</h2>
          {detail.invoice ? (
            <Link
              className="text-sm font-bold underline underline-offset-4"
              href={detailHref(detail.invoice.id, list)}
            >
              請求書 {detail.invoice.number}
            </Link>
          ) : detail.sale ? (
            <BooksLink
              className="text-sm font-bold underline underline-offset-4"
              href={`/entries/${detail.sale.id}`}
            >
              取引 · {detail.sale.description}
            </BooksLink>
          ) : (
            <>
              <p className="text-sm text-muted">取引未紐づけ</p>
              {unlinked && !receipt.voided && !blocked ? (
                <ReceiptLinkForm receiptId={id} candidates={linkCandidates} />
              ) : null}
            </>
          )}
        </section>
      )}
      {delivery?.sentAt ? (
        <section className="mt-6 space-y-3">
          <h2 className="font-bold">送付履歴</h2>
          <p className="text-sm">
            {formatDateTime(delivery.sentAt)} · {delivery.sentTo ?? "郵送・手渡し"}
          </p>
          {failed.map((row) => (
            <p className="text-sm" key={row.id}>
              {formatDateTime(row.at)} · メールが届きませんでした
            </p>
          ))}
          {sentFiles.length ? (
            <p className="text-sm break-words">添付 {sentFiles.join("、")}</p>
          ) : null}
        </section>
      ) : null}
      <OwnDetail on="invoice" id={id} />
    </>
  );
}
