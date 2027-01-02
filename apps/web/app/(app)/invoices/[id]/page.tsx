import { documentDeal, DocumentDealPanel } from "@/lib/document-deals";
import { OwnDetail } from "@/lib/own/detail";
import { BooksLink } from "@/components/app-shell/books-context";
import { currentUser } from "@/lib/authz";
import { InvoicePageControls } from "../_components/invoice-page-controls";
import { MoreMenu } from "@/components/ui/more-menu";
import { actionReturn, withActionReturn } from "@/lib/action-center-view";
import {
  canResolveInvoiceMailAttempt,
  customerReplyTo,
  customerMailReturns,
  CARD_LINK_ERROR,
  getInvoiceDetail,
  tradeOrigin,
  getInvoiceReceipts,
  loadDepositCandidates,
  loadInvoiceFormOptions,
  loadInvoiceHistory,
  listOrderPayments,
  listDocumentPresets,
  listDocumentMailAttachments,
  documentMailScheduleSummary,
  todayInJapan,
  type InvoiceDetail,
  type InvoiceRef,
} from "@niho-finance/db";
import {
  formatYen,
  INVOICE_DOC_TYPE_LABELS,
  INVOICE_STATUS_LABELS,
  invoiceDueNow,
  isSupplierDocument,
  type CalendarDate,
  INVOICE_ROUNDING_LABELS,
} from "@niho-finance/ledger";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Button, ButtonLink, buttonClass } from "@/components/ui/button";
import { InfoButton } from "@/components/ui/info-button";
import { PageHeader } from "@/components/ui/page-header";
import { db, loadCompanyFeatures } from "@/lib/data";
import { invoicePdfFileNames, toInvoicePdfData } from "@/lib/pdf/invoice";
import { entryNo, formatDate, formatDateTime, formatYenDisplay } from "@/lib/format";
import { MailReturn } from "../_components/mail-return";
import { MailAttachments } from "../_components/mail-attachments";
import { shouldRemind } from "../_lib/mail-draft";
import { ScheduleControls } from "../../sales/send/schedule-controls";
import { PaymentReview } from "../_components/payment-review";
import { CardPaymentRecovery, CardPaymentStatus } from "../_components/card-payment-controls";
import { InvoiceDocument } from "../_components/invoice-document";
import { InvoiceIssueReview } from "../_components/invoice-issue-review";
import { InvoiceHistory } from "../_components/invoice-history";
import {
  InvoiceOperations,
  MailButton,
  InvoiceIssueButton,
  InvoiceMailOperation,
  InvoiceMarkSentOperation,
  UndoManualSendingButton,
  type InvoiceOperationsModel,
} from "../_components/invoice-operations";
import {
  detailHref,
  editInvoiceHref,
  documentName,
  listContext,
  listHref,
  newInvoiceHref,
} from "../_components/list-query";
import { RecordPaymentButton, type PaymentSheetModel } from "../_components/payment-controls";
import type { AdvanceControlModel } from "../_components/advance-control";
import { PaymentsSection } from "../_components/payments-section";
import {
  IssueReceiptButton,
  ReceiptSection,
  type ReceiptSectionModel,
} from "../_components/receipt-section";
import { SavePdfButton } from "../_components/save-pdf-button";
import { receiptDetailHref } from "../../sales/receipt-links";
import { buildInvoiceMailDraft, buildInvoiceReminderDraft } from "../_lib/mail-draft";

export const metadata: Metadata = { title: "書類の詳細" };

function Band({ tone = "muted", children }: { tone?: "muted" | "warn"; children: ReactNode }) {
  return (
    <p
      className={`rounded-lg px-3.5 py-2.5 text-[14px] ${
        tone === "warn" ? "bg-warn-soft text-warn" : "bg-surface-2 text-text"
      }`}
    >
      {children}
    </p>
  );
}

function DocumentLink({ document, list }: { document: InvoiceRef; list: string }) {
  return (
    <Link href={detailHref(document.id, list)} className="font-bold underline underline-offset-4">
      {documentName(document)}
    </Link>
  );
}

function EntryLink({ entry }: { entry: { id: string; no: number } }) {
  return (
    <BooksLink href={`/entries/${entry.id}`} className="font-bold underline underline-offset-4">
      {entryNo(entry.no)}
    </BooksLink>
  );
}

/** A receipt for the client section (no bigint). */
function receiptRow(receipt: {
  id: string;
  number: string;
  issueDate: CalendarDate;
  amount: bigint;
  proviso: string;
  pdfDocumentId: string | null;
  voidReason: string | null;
}): ReceiptSectionModel["voided"][number] {
  return {
    id: receipt.id,
    number: receipt.number,
    issueDate: receipt.issueDate,
    amountText: formatYenDisplay(receipt.amount),
    proviso: receipt.proviso,
    pdfDocumentId: receipt.pdfDocumentId,
    voidReason: receipt.voidReason,
  };
}

/** The bands of the detail (18 §9.1), only the ones that apply. */
function Bands({
  detail,
  blockedEdit,
  books,
}: {
  detail: InvoiceDetail;
  blockedEdit: boolean;
  books: boolean;
}) {
  const bands: ReactNode[] = [];
  const { actions } = detail;
  if (blockedEdit && actions.blocked.edit) {
    bands.push(
      <Band key="blocked-edit" tone="warn">
        {actions.blocked.edit}
      </Band>,
    );
  }
  if (detail.status === "draft") {
    const paymentProblem = detail.cardPaymentProblem || detail.cardAmountProblem;
    if (actions.blocked.issue && !(detail.draftReviewToken && paymentProblem)) {
      bands.push(
        <Band key="issue" tone="warn">
          発行できません。{actions.blocked.issue}
        </Band>,
      );
    }
  }
  if (detail.status === "void") {
    const discarded = detail.issuedAt === null;
    bands.push(
      <Band key="void">
        {discarded ? "破棄した下書きです" : `無効 · 理由 ${detail.voidReason ?? "—"}`}
        {books && !discarded && detail.journalEntry?.reversal ? (
          <>
            反対仕訳 <EntryLink entry={detail.journalEntry.reversal} />
          </>
        ) : null}
      </Band>,
    );
  }
  // 発行した PDF の写し (18 §11): kept as a 証憑, or offered again when saving it failed.
  if (
    !detail.pdfDocumentId &&
    !(detail.paymentMethods?.includes("card") && !detail.cardPaymentUrl) &&
    (detail.status === "issued" || detail.status === "sent" || detail.status === "paid")
  ) {
    bands.push(
      <Band key="pdf" tone="warn">
        <span className="mr-3">発行した PDF がまだ証憑に保存されていません</span>
        <SavePdfButton invoiceId={detail.id} />
      </Band>,
    );
  }
  if (books && detail.journalEntry?.voided && detail.status !== "void") {
    bands.push(
      <Band key="entry" tone="warn">
        売掛金の仕訳 <EntryLink entry={detail.journalEntry} />{" "}
        は取消済みです。入金できません。書類を無効にして、複製して発行し直してください
      </Band>,
    );
  }
  if (bands.length === 0) return null;
  return <div className="mb-4 flex flex-col gap-2">{bands}</div>;
}

function RelatedDocuments({
  detail,
  list,
  books,
  receipt,
}: {
  detail: InvoiceDetail;
  list: string;
  books: boolean;
  receipt?: { id: string; number: string } | null;
}) {
  const { source, revisionSource, revision, convertedTo, consolidationSources } = detail;
  if (
    !receipt &&
    !detail.pdfDocumentId &&
    !detail.recurring &&
    !(books && detail.journalEntry) &&
    !source &&
    !revisionSource &&
    !revision &&
    !convertedTo.length &&
    !consolidationSources.length
  )
    return null;
  return (
    <section
      aria-labelledby="invoice-related"
      className="mb-4 rounded-card border border-border p-4"
    >
      <h2 id="invoice-related" className="mb-2 text-[15px] font-extrabold">
        関連する書類
      </h2>
      {receipt && (
        <p className="mb-2 text-sm">
          <Link className="font-bold underline" href={receiptDetailHref(receipt.id, list)}>
            領収書 {receipt.number}
          </Link>
        </p>
      )}
      {detail.recurring && (
        <p className="mb-2 text-sm">
          <Link className="font-bold underline" href={`/invoices/recurring/${detail.recurring.id}`}>
            定期請求 {detail.recurring.name}（{detail.recurring.monthLabel}の予定）
          </Link>
        </p>
      )}
      {books && detail.journalEntry && (
        <p className="mb-2 text-sm">
          売掛金の仕訳 <EntryLink entry={detail.journalEntry} />
        </p>
      )}
      {detail.pdfDocumentId && (
        <p className="mb-2 text-sm">
          <Link
            className="font-bold underline"
            href={
              books
                ? `/documents/${detail.pdfDocumentId}`
                : `/api/documents/${detail.pdfDocumentId}/file`
            }
          >
            発行した PDF の証憑
          </Link>
        </p>
      )}
      {source ? (
        <p className="mb-2 text-[13px]">
          変換元 <DocumentLink document={source} list={list} />
        </p>
      ) : null}
      {consolidationSources.length ? (
        <ul aria-label="合算した書類" className="mb-2 space-y-1 text-[13px]">
          {consolidationSources.map((document) => (
            <li key={document.id}>
              変換元 <DocumentLink document={document} list={list} />
            </li>
          ))}
        </ul>
      ) : null}
      {revisionSource ? (
        <p className="mb-2 text-[13px]">
          改訂元 <DocumentLink document={revisionSource} list={list} />
        </p>
      ) : null}
      {revision ? (
        <p className="mb-2 text-[13px]">
          修正版 <DocumentLink document={revision} list={list} /> ·{" "}
          {INVOICE_STATUS_LABELS[revision.status]}
        </p>
      ) : null}
      {convertedTo.length ? (
        <ul aria-label="作成した書類" className="mb-2 space-y-1 text-[13px]">
          {convertedTo.map((document) => (
            <li key={document.id}>
              <DocumentLink document={document} list={list} /> ·{" "}
              {INVOICE_STATUS_LABELS[document.status]}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** 請求の詳細 (18 §9): the bands, the document, the operations, the payments and the history. */
export default async function InvoiceDetailPage({
  params,
  searchParams,
}: PageProps<"/invoices/[id]">) {
  const { id } = await params;
  const query = await searchParams;
  const origin = actionReturn(query.actionReturn);
  const requestedList = listContext(query.list);
  const prisma = await db();
  const { books, payables } = await loadCompanyFeatures();
  const today = todayInJapan();
  const detail = await getInvoiceDetail(prisma, id, { today });
  if (!detail) notFound();
  const user = detail.invoicePage ? await currentUser() : null;
  const canManagePage =
    user &&
    user.state !== "unregistered" &&
    !user.payrollOnly &&
    (user.role === "owner" || user.role === "accountant") &&
    detail.status !== "draft";
  const supplier = isSupplierDocument(detail.docType);
  const listQuery =
    requestedList ||
    (supplier
      ? `type=${detail.docType === "purchase_order" ? "purchase-order" : "payment-notice"}`
      : "");
  const orderPayments =
    detail.docType === "purchase_order" ? await listOrderPayments(prisma, id) : [];
  const orderRemaining = detail.total - orderPayments.reduce((sum, row) => sum + row.amount, 0n);
  const planOrder =
    books && detail.docType === "purchase_order" && detail.status === "sent" && orderRemaining > 0n;
  const [history, replyTo, returns] = await Promise.all([
    loadInvoiceHistory(prisma, id),
    customerReplyTo(prisma),
    customerMailReturns(prisma, { invoiceId: id }),
  ]);
  const { actions } = detail;
  const name = documentName(detail);
  const issued = detail.issuedAt !== null;
  const missingCardLink =
    issued && detail.paymentMethods?.includes("card") && !detail.cardPaymentUrl;
  const recoverCard = missingCardLink && detail.status !== "void";
  const reviewToken = !detail.revisionSource ? detail.draftReviewToken : null;
  const pdfHref = `/invoices/${detail.id}/pdf`;

  let paymentModel: PaymentSheetModel | null = null;
  let settlement: AdvanceControlModel | null = null;
  const refundable = !!detail.advance && (detail.advanceRemaining ?? 0n) > 0n;
  const options = actions.canPay || refundable ? await loadInvoiceFormOptions(prisma) : null;
  const wallets = (options?.wallets ?? []).map((wallet) => ({
    id: wallet.id,
    label: `${wallet.name}（${
      wallet.subAccountName
        ? `${wallet.accountName} / ${wallet.subAccountName}`
        : wallet.accountName
    }）`,
    isBank: wallet.kind === "bank",
  }));
  const sources = detail.advance
    ? []
    : (options?.advances ?? []).filter((item) => item.partnerId === detail.canonicalPartnerId);
  if (options && (refundable || sources.length > 0))
    settlement = {
      invoiceId: id,
      name,
      today,
      wallets,
      refund: refundable ? String(detail.advanceRemaining) : undefined,
      posting: detail.revenueDate ?? detail.issueDate,
      balance: (detail.balance ?? 0n).toString(),
      sources,
    };
  if (actions.canPay) {
    const candidates = await loadDepositCandidates(prisma, id);
    paymentModel = {
      invoiceId: id,
      name,
      balance: (detail.balance ?? 0n).toString(),
      issueDate: detail.issueDate,
      revenueDate: detail.revenueDate ?? detail.issueDate,
      today,
      wallets,
      candidates: candidates.map((candidate) => ({
        id: candidate.id,
        walletId: candidate.walletId,
        walletName: candidate.walletName,
        txnDate: candidate.txnDate,
        description: candidate.description,
        amount: candidate.amount.toString(),
        difference: candidate.difference.toString(),
      })),
    };
  }

  const [schedule, presets, attachments, approval] = await Promise.all([
    documentMailScheduleSummary(prisma, { invoiceId: id }),
    listDocumentPresets(prisma),
    listDocumentMailAttachments(prisma, { invoiceId: id }),
    prisma.documentIssueApproval.findUnique({
      where: { invoiceId: id },
      select: { status: true, reason: true },
    }),
  ]);
  const preset = presets[detail.docType];
  // Only what differs from the usual: revenue on the issue date, tax truncated.
  const revenueDate =
    !detail.advance && detail.docType === "invoice" && detail.revenueDate !== detail.issueDate
      ? detail.revenueDate
      : null;
  const rounding =
    !detail.advance && detail.docType === "invoice" && detail.invoiceRounding !== "truncate"
      ? detail.invoiceRounding
      : null;
  const attachmentFiles = attachments.map(({ id, filename, document }) => ({
    id,
    filename,
    byteSize: document.byteSize,
  }));
  const remind = shouldRemind(detail);
  const referenceMail = [...history]
    .reverse()
    .find(
      ({ action, after }) =>
        action === "invoice.send" &&
        after &&
        typeof after === "object" &&
        !Array.isArray(after) &&
        typeof after.mailSubject === "string" &&
        after.mailSubject.includes("お支払いのご確認"),
    );
  const unresolved =
    detail.mailAttemptStatus === "processing" || detail.mailAttemptStatus === "uncertain";
  const scheduled = schedule?.status === "pending" || schedule?.status === "processing";
  const operations: InvoiceOperationsModel = {
    id: detail.id,
    docType: detail.docType,
    advance: detail.advance,
    name,
    partnerName: detail.recipient.name,
    partnerEmail: detail.recipient.email,
    sentTo: detail.sentTo,
    sentAt: detail.sentAt?.toISOString() ?? null,
    pdfDocumentId: detail.pdfDocumentId,
    remind,
    mailAttempt:
      unresolved && detail.mailAttemptKey
        ? { key: detail.mailAttemptKey, canResolve: canResolveInvoiceMailAttempt(detail) }
        : null,
    totalText: formatYenDisplay(detail.total),
    issueDate: detail.issueDate,
    revenueDate: detail.revenueDate ?? detail.issueDate,
    plannedNumber: detail.plannedNumber,
    revisionSourceNumber: detail.revisionSource?.number,
    qualified: detail.qualified,
    receivableNo:
      detail.journalEntry && !detail.journalEntry.voided ? detail.journalEntry.no : null,
    canEdit: actions.canEdit && approval?.status !== "pending",
    canIssue: actions.canIssue && !approval,
    isDraft: detail.status === "draft",
    canDiscard: actions.canDiscard && approval?.status !== "pending",
    canSend: actions.canSend && !scheduled && !missingCardLink,
    canVoid: actions.canVoid && !unresolved && !scheduled,
    canCopy: detail.status !== "draft",
    canMakeRecurring: actions.canMakeRecurring,
    listQuery,
    mail:
      detail.status === "draft" || detail.status === "void" || scheduled || missingCardLink
        ? null
        : {
            ...(remind ? buildInvoiceReminderDraft(detail) : buildInvoiceMailDraft(detail, preset)),
            replyTo,
            attachmentName: invoicePdfFileNames(detail).utf8FileName,
            attachments: attachmentFiles,
          },
  };

  const receipts =
    detail.docType === "invoice" ? await getInvoiceReceipts(prisma, id, { today }) : null;
  const receiptModel: ReceiptSectionModel | null = receipts?.available
    ? {
        invoiceId: id,
        invoiceName: name,
        current: receipts.current ? receiptRow(receipts.current) : null,
        voided: receipts.voided.map(receiptRow),
        canIssue: receipts.canIssue,
        startOpen: query.receipt === "create",
        blocked: receipts.blocked,
        today,
        defaults: {
          proviso: receipts.defaults.proviso,
          receivedOn: receipts.defaults.receivedOn,
          // The 見本 in the sheet repeats the PDF's 「¥ … -」, so the ASCII `-` stays (05-ui-ux §3.1).
          amountText: formatYen(receipts.defaults.amount),
          recipientName: receipts.defaults.recipientName,
          recipientContactName: receipts.defaults.recipientContactName,
          stampHelp: receipts.defaults.stampHelp,
          note: presets.receipt?.note ?? "",
        },
      }
    : null;

  const convert = detail.actions.convertTo.includes("invoice");
  const receiptPrimary = Boolean(receiptModel?.canIssue);
  // They never got the document: send it again, not a reminder.
  const resend = returns.length ? buildInvoiceMailDraft(detail, preset) : null;
  // The notice below the header holds the one green button until the document is delivered.
  const undelivered = returns.some((notice) => !notice.ccOnly);
  const emailPrimary = Boolean(
    operations.mailAttempt ||
    (operations.mail && !undelivered && (remind || !detail.sentAt) && detail.status !== "paid"),
  );
  const payPrimary = Boolean(paymentModel && !emailPrimary && !receiptPrimary);
  const conversion = (type: (typeof detail.actions.convertTo)[number], primary = false) => (
    <ButtonLink
      key={type}
      href={withActionReturn(
        newInvoiceHref({ type, from: detail.id, list: listQuery }),
        origin?.back.href,
      )}
      size="sm"
      variant={primary ? "primary" : "secondary"}
    >
      {INVOICE_DOC_TYPE_LABELS[type]}にする
    </ButtonLink>
  );
  const primary = recoverCard ? (
    <CardPaymentRecovery id={id} />
  ) : planOrder ? (
    <ButtonLink
      href={`/expenses/orders/${id}/payable?list=${encodeURIComponent(listQuery)}`}
      variant="primary"
      size="sm"
    >
      支払予定を作る
    </ButtonLink>
  ) : operations.isDraft ? (
    operations.revisionSourceNumber ? (
      <InvoiceIssueButton model={operations} />
    ) : (
      <ButtonLink href="#invoice-document" size="sm" variant="primary">
        発行内容を確認
      </ButtonLink>
    )
  ) : emailPrimary ? (
    <InvoiceMailOperation model={operations} primary />
  ) : payPrimary && paymentModel ? (
    <RecordPaymentButton model={paymentModel} primary={!undelivered} />
  ) : receiptPrimary && receiptModel ? (
    <IssueReceiptButton model={receiptModel} />
  ) : convert ? (
    conversion("invoice", true)
  ) : null;

  const canSchedule =
    !missingCardLink &&
    (detail.status === "issued" || (detail.status === "paid" && Boolean(schedule))) &&
    !detail.sentAt &&
    (!unresolved || Boolean(schedule));
  const scheduleHref = `/sales/send?${new URLSearchParams({ id, list: listQuery, detail: "1", schedule: "1" })}`;

  const meta = [
    INVOICE_STATUS_LABELS[detail.status],
    issued ? `${formatDate(detail.issueDate)} 発行` : `発行日 ${formatDate(detail.issueDate)}`,
    detail.recipient.name,
    !detail.advance && !detail.qualified
      ? detail.issuer.invoiceRegistrationNumber
        ? "区分記載請求書"
        : "区分記載請求書（登録番号なし）"
      : null,
    detail.billing && issued
      ? `請求済み ${formatYenDisplay(detail.billing.billed)} 円 ／ 残り ${formatYenDisplay(detail.billing.remaining)} 円`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <PageHeader
        title={name}
        meta={meta}
        back={
          origin?.back ?? {
            href: listHref(listQuery),
            label: supplier ? "経費・支払" : "売上・請求",
          }
        }
        actions={
          <>
            {detail.docType === "payment_notice" ? (
              <InfoButton label="支払通知書の説明">
                仕入税額控除の根拠には相手の請求書を使います。
              </InfoButton>
            ) : null}
            {detail.orderId && detail.docType === "quote" && (await documentDeal(prisma, {})) && (
              <ButtonLink href={"/customers/orders/" + detail.orderId}>受注を開く</ButtonLink>
            )}
            {primary}
            <MoreMenu>
              {recoverCard &&
              detail.cardPaymentFailure &&
              detail.status === "issued" &&
              !detail.sentAt &&
              !detail.pdfDocumentId ? (
                <CardPaymentRecovery
                  id={id}
                  skip
                  bankFallback={detail.paymentMethods?.length === 1}
                />
              ) : null}
              {paymentModel && !payPrimary ? (
                <RecordPaymentButton model={paymentModel} primary={false} />
              ) : null}
              {!emailPrimary ? <InvoiceMailOperation model={operations} /> : null}
              {canSchedule && !schedule ? (
                <ScheduleControls id={id} schedule={null} href={scheduleHref} />
              ) : null}
              <InvoiceMarkSentOperation model={operations} />
              {canManagePage && detail.invoicePage ? (
                <InvoicePageControls id={id} page={detail.invoicePage} />
              ) : null}
              {detail.sentAt && !detail.sentTo && !detail.mailAttemptStatus && !scheduled ? (
                <UndoManualSendingButton id={id} />
              ) : null}
              {detail.actions.convertTo
                .filter(
                  (type) =>
                    type !== "invoice" || Boolean(emailPrimary || payPrimary || receiptPrimary),
                )
                .map((type) => conversion(type))}
              <InvoiceOperations model={operations} />
              {detail.status !== "void" &&
                !actions.canVoid &&
                detail.payments.some((p) => !p.cancelled && !p.printed) && (
                  <div className="text-sm">
                    <Button size="sm" disabled>
                      無効にする
                    </Button>
                    <p>先に入金を取り消してください</p>
                  </div>
                )}
              {!missingCardLink ? (
                <>
                  <a
                    href={pdfHref}
                    target="_blank"
                    rel="noopener"
                    className={buttonClass({ size: "sm", variant: "ghost" })}
                  >
                    PDF を開く
                  </a>
                  <a
                    href={`${pdfHref}?download=1`}
                    className={buttonClass({ size: "sm", variant: "ghost" })}
                  >
                    PDF を保存
                  </a>
                </>
              ) : null}
            </MoreMenu>
          </>
        }
      />
      {returns.map((notice) => (
        <MailReturn key={notice.id} notice={notice} id={id}>
          {operations.mail && resend && !operations.mailAttempt ? (
            <MailButton
              model={{ ...operations, remind: false }}
              mail={{
                ...operations.mail,
                ...resend,
                to: resend.to || notice.to,
                cc: resend.cc || notice.cc,
              }}
              sent
              primary={!notice.ccOnly}
              correctAddress
            />
          ) : null}
        </MailReturn>
      ))}
      {recoverCard ? (
        <p role="alert" className="mb-3 text-sm font-bold text-danger">
          {CARD_LINK_ERROR}
        </p>
      ) : null}
      {detail.cardPaymentUrl ? (
        <CardPaymentStatus
          url={detail.cardPaymentUrl}
          active={!!detail.cardPaymentActive}
          paid={!!detail.cardPaymentPaid}
        />
      ) : null}
      <dl id="invoice-sending" className="mb-4 grid grid-cols-2 gap-3 text-sm md:flex md:gap-8">
        <div>
          <dt className="font-bold text-muted">合計</dt>
          <dd className="num">{formatYenDisplay(detail.total)} 円</dd>
        </div>
        {detail.docType === "invoice" && (
          <div>
            <dt className="font-bold text-muted">残高</dt>
            <dd className="num">
              {detail.balance === null ? "—" : formatYenDisplay(detail.balance) + " 円"}
            </dd>
          </div>
        )}
        {detail.docType !== "delivery" && (
          <div>
            <dt className="font-bold text-muted">
              {detail.docType === "quote" ? "有効期限" : "支払期限"}
            </dt>
            <dd className="num">
              {detail.dueDate ? formatDate(detail.dueDate) : "—"}
              {detail.overdue ? ` · ${detail.overdueDays} 日超過` : null}
              {detail.paidOn ? ` · ${formatDate(detail.paidOn)} 入金済み` : null}
              {referenceMail ? ` · 前回の催促 ${formatDateTime(referenceMail.at)}` : null}
            </dd>
          </div>
        )}
        <div className="min-w-0">
          <dt className="font-bold text-muted">送付</dt>
          <dd className="break-words">
            {operations.mailAttempt
              ? operations.mailAttempt.canResolve
                ? "結果確認中"
                : "送付処理中"
              : scheduled
                ? schedule?.status === "processing"
                  ? "送付処理中"
                  : schedule?.heldAt
                    ? "送付予約（確認待ち）"
                    : "送付予約"
                : detail.sentAt
                  ? `送付済み ${formatDateTime(detail.sentAt)} · ${detail.sentTo || "記録なし"}`
                  : "未送付"}
          </dd>
          {detail.invoicePage?.created ? (
            <>
              <dt className="mt-2 font-bold text-muted">
                受取ページ
                <InfoButton label="受取ページが開かれた日時">
                  メールの安全確認の仕組みが開いた日時も入ります
                </InfoButton>
              </dt>
              <dd className="break-words">
                {detail.invoicePage.stopped
                  ? "停止中"
                  : detail.invoicePage.lastOpenedAt
                    ? `最後に開かれた日時 ${formatDateTime(detail.invoicePage.lastOpenedAt)}`
                    : "未開封"}
              </dd>
            </>
          ) : null}
        </div>
      </dl>
      <Bands books={books} detail={detail} blockedEdit={query.blocked === "edit"} />
      <RelatedDocuments
        detail={detail}
        list={listQuery}
        books={books}
        receipt={receipts?.current}
      />
      {detail.docType !== "payment_notice" && <DocumentDealPanel kind="invoice" id={id} />}
      {approval && detail.status === "draft" ? (
        <p className="mb-3 rounded-lg bg-surface-2 p-3 text-sm">
          {approval.status === "pending"
            ? "発行の承認を申請中です"
            : approval.reason
              ? `差戻し · ${approval.reason}`
              : "本人の画面から発行を申請する下書きです"}
        </p>
      ) : null}
      {canSchedule && schedule ? (
        <>
          <ScheduleControls id={id} schedule={schedule} href={scheduleHref} />
          {schedule.pageFailure && detail.invoicePage ? (
            <p role="alert" className="mb-3 break-words text-sm text-danger">
              受取ページの URL を用意できませんでした。URL
              を作り直すか、送付内容を確認して送り直してください
            </p>
          ) : null}
        </>
      ) : null}
      {!missingCardLink ? (
        <MailAttachments
          target={{ invoiceId: id }}
          files={attachmentFiles}
          editable={detail.status !== "void" && !unresolved && approval?.status !== "pending"}
        />
      ) : null}
      <div id="invoice-document" className="scroll-mt-20">
        {revenueDate || rounding ? (
          <p className="mb-2 flex flex-wrap gap-x-4 text-sm text-muted">
            {revenueDate ? <span>売上の計上日 {formatDate(revenueDate)}</span> : null}
            {rounding ? <span>端数処理 {INVOICE_ROUNDING_LABELS[rounding]}</span> : null}
          </p>
        ) : null}
        {reviewToken && !approval ? (
          <InvoiceIssueReview
            key={reviewToken}
            invoiceId={detail.id}
            token={reviewToken}
            allowed={actions.canIssue}
            replyTo={replyTo}
            defaults={buildInvoiceMailDraft(detail, preset)}
            attachments={attachmentFiles}
          >
            <p className="mb-2 text-sm">
              {detail.advance
                ? "発行では売上を計上しません。入金したときに前受金に計上します"
                : detail.docType === "invoice"
                  ? "発行すると番号が確定し、請求書は売掛金を計上します"
                  : "発行すると番号が確定します"}
            </p>
            <p className="mb-2 text-sm">
              {detail.plannedNumber ? `予定番号 ${detail.plannedNumber} · ` : ""}
              {formatYenDisplay(detail.total)} 円（税込）
              {detail.advances?.length
                ? ` · 今回の請求額 ${formatYenDisplay(
                    invoiceDueNow(
                      detail.total,
                      detail.advances.map((item) => ({ amount: BigInt(item.amount) })),
                    ),
                  )} 円`
                : ""}
            </p>
            {detail.docType === "invoice" ? (
              <PaymentReview detail={detail} editHref={editInvoiceHref(id, listQuery)} />
            ) : null}
            <iframe
              title="発行前のPDF"
              src={`${pdfHref}?review=${reviewToken}`}
              className="h-[27rem] w-full rounded-lg border border-border bg-surface-2"
            />
          </InvoiceIssueReview>
        ) : (
          <InvoiceDocument detail={toInvoicePdfData(detail)} />
        )}
      </div>
      {detail.internalMemo ? (
        <section
          aria-label="社内メモ"
          className="mt-4 rounded-card border border-border bg-surface-2 p-4"
        >
          <h2 className="text-[14px] font-extrabold">社内メモ</h2>
          <p className="mt-2 whitespace-pre-wrap text-[13px]">{detail.internalMemo}</p>
        </section>
      ) : null}
      {detail.docType === "invoice" && issued ? (
        <PaymentsSection
          books={books}
          detail={detail}
          candidates={paymentModel?.candidates.length}
          settlement={settlement}
        />
      ) : null}
      {receiptModel ? <ReceiptSection model={receiptModel} showCreate={!receiptPrimary} /> : null}
      {books && detail.docType === "purchase_order" && issued ? (
        <section className="mt-5 space-y-2">
          <h2 className="font-bold">支払予定</h2>
          <p className="text-sm">
            未登録の金額 <strong className="num">{formatYenDisplay(orderRemaining)} 円</strong>
          </p>
          <ul className="divide-y divide-border">
            {orderPayments.map((payment) => (
              <li
                key={payment.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
              >
                <Link
                  href={`/expenses/payables/manual/${payment.id}`}
                  className="font-bold underline"
                >
                  {tradeOrigin(payment).title}
                </Link>
                <span className="num">{formatYenDisplay(payment.amount)} 円</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {detail.supplierDetails?.kind === "notice" &&
      (books || (detail.supplierDetails.source.kind !== "manual" && payables)) ? (
        <p className="mt-5 text-sm">
          <Link
            href={
              detail.supplierDetails.source.kind === "manual"
                ? `/expenses/payables/manual/${detail.supplierDetails.source.id}`
                : `/payables/${detail.supplierDetails.source.id}`
            }
            className="font-bold underline"
          >
            元の支払予定を開く
          </Link>
        </p>
      ) : null}
      <InvoiceHistory rows={history} />
      <OwnDetail on="invoice" id={id} />
    </>
  );
}
