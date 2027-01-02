import {
  CARD_LINK_ERROR,
  finishInvoiceMail,
  ensureInvoicePageUrl,
  getInvoiceDetail,
  matchDocumentMailAttachments,
  invoiceMailSchema,
  reserveInvoiceMail,
  SettingsError,
  todayInJapan,
  type Db,
  type InvoiceMailFailure,
  type InvoiceDetail,
  type InvoiceMailInput,
} from "@niho-finance/db";
import { CARD_URL_TOKEN, INVOICE_PAGE_URL_TOKEN } from "@niho-finance/ledger";
import { invoicePdfFileNames } from "@/lib/pdf/invoice";
import type { MailSource } from "@/lib/mail/source";
import type { MailTransport } from "@/lib/mail";
import { sendCustomerMail } from "./customer-mail";
import { extraMailFiles, type ScheduledDelivery } from "./extra-mail-files";
import { prepareIssuedInvoice, readFile } from "./evidence";
import { invoicePdfBytes } from "./issued-pdf";

export interface SentInvoiceMail {
  transport: MailTransport;
  to: string[];
  recorded: boolean;
}

export type InvoiceMailOutcome =
  | { status: "sent" | "already_sent" | "processing" | "unavailable" }
  | { status: "uncertain"; message?: string }
  | { status: "retryable"; message: string; pageFailure?: true; senderRetry?: boolean }
  | { status: "logged" };

export interface InvoiceMailReview {
  source?: MailSource;
  key: string;
  pdfDocumentId: string | null;
  attachmentIds?: string[];
  schedule?: ScheduledDelivery;
  review: Parameters<typeof reserveInvoiceMail>[2]["review"];
}

export async function deliverReviewedInvoiceMail(
  db: Db,
  id: string,
  reviewed: InvoiceMailReview,
  data: ReturnType<typeof invoiceMailSchema.parse>,
  options: { actor: string },
  detail?: InvoiceDetail | null,
): Promise<InvoiceMailOutcome> {
  if (detail === undefined) detail = await getInvoiceDetail(db, id, { today: todayInJapan() });
  if (
    detail?.paymentMethods?.includes("card") &&
    !detail.pdfDocumentId &&
    !reviewed.pdfDocumentId
  ) {
    const preparation = await prepareIssuedInvoice(db, id, options);
    if (preparation.error) return { status: "retryable", message: preparation.error };
    detail = await getInvoiceDetail(db, id, { today: todayInJapan() });
    reviewed = { ...reviewed, pdfDocumentId: detail?.pdfDocumentId ?? null };
  }
  if (detail?.paymentMethods?.includes("card") && !detail.cardPaymentUrl)
    return { status: "retryable", message: CARD_LINK_ERROR };
  let text = data.text.replaceAll(CARD_URL_TOKEN, detail?.cardPaymentUrl ?? CARD_URL_TOKEN);
  if (text.includes(CARD_URL_TOKEN) || data.subject.includes(CARD_URL_TOKEN))
    return { status: "retryable", message: "カード決済の URL を確認してください" };
  if (
    !detail ||
    (detail.pdfDocumentId !== reviewed.pdfDocumentId &&
      !(reviewed.schedule && reviewed.pdfDocumentId === null))
  )
    return { status: "unavailable" };
  const files = await matchDocumentMailAttachments(db, { invoiceId: id }, reviewed.attachmentIds);
  if (!files) return { status: "unavailable" };
  if (data.subject.includes(INVOICE_PAGE_URL_TOKEN))
    return {
      status: "retryable",
      pageFailure: true,
      message: `件名の「${INVOICE_PAGE_URL_TOKEN}」を消してください`,
    };
  if (text.includes(INVOICE_PAGE_URL_TOKEN)) {
    const url =
      detail.invoicePage && !detail.invoicePage.stopped
        ? await ensureInvoicePageUrl(db, id, { ...options, readFile }).catch(() => null)
        : null;
    if (!url)
      return {
        status: "retryable",
        pageFailure: true,
        message: detail.invoicePage
          ? `受取ページの URL を作り直すか、本文の「${INVOICE_PAGE_URL_TOKEN}」を消してください`
          : `本文の「${INVOICE_PAGE_URL_TOKEN}」を消してください`,
      };
    text = text.replaceAll(INVOICE_PAGE_URL_TOKEN, url);
  }
  const reserved = await reserveInvoiceMail(
    db,
    id,
    {
      key: reviewed.key,
      pdfDocumentId: reviewed.pdfDocumentId,
      review: reviewed.review,
      attachmentIds: reviewed.schedule ? undefined : files.map(({ id }) => id),
      scheduleId: reviewed.schedule?.id,
    },
    options,
  );
  if (reserved !== "reserved") return { status: reserved };

  async function recordFailure(failure: InvoiceMailFailure, outcome: InvoiceMailOutcome) {
    try {
      const recorded = await finishInvoiceMail(db, id, reviewed.key, failure, options);
      if (recorded === "recorded") return outcome;
      return { status: recorded } satisfies InvoiceMailOutcome;
    } catch {
      return { status: "uncertain" } satisfies InvoiceMailOutcome;
    }
  }

  let attachments: { filename: string; content: Buffer; contentType: string }[];
  try {
    attachments = [
      {
        filename: invoicePdfFileNames(detail).utf8FileName,
        content: Buffer.from(await invoicePdfBytes(db, detail)),
        contentType: "application/pdf",
      },
      ...(await extraMailFiles(reviewed.schedule?.files ?? files)),
    ];
  } catch {
    return recordFailure(
      { status: "failed", error: "before_smtp" },
      {
        status: "retryable",
        message: "PDF を用意できませんでした。PDF を開けることを確認してください",
      },
    );
  }

  try {
    const result = await sendCustomerMail(
      db,
      { invoiceId: id },
      {
        to: data.to,
        cc: data.cc,
        subject: data.subject,
        text,
        attachments,
      },
      options.actor,
      undefined,
      reviewed.source,
    );
    if (!result.ok) {
      const error = result.deliveryFailure;
      if (error === "before_smtp" || error === "smtp_rejected") {
        return recordFailure(
          { status: "failed", error },
          {
            status: "retryable",
            senderRetry: result.category === "auth" || result.category === "stopped",
            message: result.category
              ? result.error
              : error === "before_smtp"
                ? "SMTP の設定を確認してください"
                : "メールサーバーが受け付けませんでした。宛先とメール設定を確認してください",
          },
        );
      }
      return recordFailure(
        { status: "uncertain", error: "smtp_unknown" },
        { status: "uncertain", ...(result.category && { message: result.error }) },
      );
    }
    if (result.transport === "log") {
      return recordFailure({ status: "failed", error: "test_transport" }, { status: "logged" });
    }
  } catch {
    return recordFailure({ status: "uncertain", error: "smtp_unknown" }, { status: "uncertain" });
  }
  try {
    const recorded = await finishInvoiceMail(
      db,
      id,
      reviewed.key,
      {
        status: "succeeded",
        sentTo: data.to.join(", "),
        subject: data.subject,
        cc: data.cc,
        attachments: (reviewed.schedule?.files ?? files).map(({ filename }) => filename),
      },
      options,
    );
    return { status: recorded === "recorded" ? "sent" : recorded };
  } catch {
    return recordFailure({ status: "uncertain", error: "record_failed" }, { status: "uncertain" });
  }
}

/** From the detail, a resend needs a new explicit review of the last recorded sending. */
export async function sendInvoiceMail(
  db: Db,
  id: string,
  input: InvoiceMailInput,
  reviewed: InvoiceMailReview,
  options: { actor: string },
  detail: InvoiceDetail | null,
): Promise<SentInvoiceMail> {
  const data = invoiceMailSchema.parse(input);
  const result = await deliverReviewedInvoiceMail(db, id, reviewed, data, options, detail);
  switch (result.status) {
    case "sent":
      return { transport: "smtp", to: data.to, recorded: true };
    case "logged":
      return { transport: "log", to: data.to, recorded: false };
    case "retryable":
      throw new SettingsError(result.message);
    case "already_sent":
      throw new SettingsError("送付の記録が変わりました。画面を読み込み直してください");
    case "processing":
      throw new SettingsError(
        "この書類を送付しています。画面を読み込み直して結果を確認してください",
      );
    case "uncertain":
      throw new SettingsError(
        result.message ?? "結果確認中です。画面を読み込み直して送付の状態を確認してください",
      );
    case "unavailable":
      throw new SettingsError("書類の状態が変わりました。画面を読み込み直してください");
  }
}
