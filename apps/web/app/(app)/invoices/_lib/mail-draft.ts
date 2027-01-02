import type { InvoiceDetail } from "@niho-finance/db";
import {
  BANK_ACCOUNT_TYPE_LABELS,
  cardPaymentNote,
  CARD_URL_TOKEN,
  INVOICE_PAGE_URL_TOKEN,
  invoiceCardAmount,
  invoicePaymentInstructions,
  dateParts,
  formatYen,
  INVOICE_DOC_TYPE_LABELS,
  INVOICE_DUE_DATE_LABELS,
  invoiceNumberLabel,
  isDraftInvoiceNumber,
  type CalendarDate,
  type InvoiceDocType,
} from "@niho-finance/ledger";

/** What the mail form starts with (18 §11); the owner edits it before sending. */
export interface InvoiceMailDraft {
  /** The partner's address, else the last destination, else empty. */
  to: string;
  cc?: string;
  subject: string;
  text: string;
}

export type InvoiceMailSource = Pick<
  InvoiceDetail,
  | "docType"
  | "paymentMethods"
  | "cardPaymentSkipped"
  | "cardPaymentUrl"
  | "cardPaymentActive"
  | "invoicePage"
  | "cardPaymentPaid"
  | "number"
  | "dueDate"
  | "total"
  | "issuer"
  | "recipient"
  | "sentTo"
  | "lastPartnerSentTo"
> &
  Partial<Pick<InvoiceDetail, "title" | "advances">>;

const AMOUNT_LABELS: Readonly<Record<InvoiceDocType, string>> = {
  invoice: "ご請求金額",
  quote: "お見積金額",
  delivery: "合計金額",
  purchase_order: "発注金額",
  payment_notice: "支払額",
};

/** `2027年1月31日`, as the PDF writes dates. */
function japaneseDate(date: CalendarDate): string {
  const { year, month, day } = dateParts(date);
  return `${year}年${month}月${day}日`;
}

/** The last destination when it was a mail address (送付済みにする may have recorded a method). */
function lastAddress(sentTo: string | null): string | null {
  if (!sentTo) return null;
  return /^[^\s@,;]+@[^\s@,;]+(\s*,\s*[^\s@,;]+@[^\s@,;]+)*$/.test(sentTo.trim())
    ? sentTo.trim()
    : null;
}

/**
 * The default mail of a document: a plain-text business letter to the partner with the amount, the
 * due date and (請求書) the 振込先, signed with the company's name. The PDF goes as an attachment.
 */
export function applyDocumentMailPreset(
  draft: InvoiceMailDraft,
  preset: { subject: string | null; text: string | null } | undefined,
  values: {
    name: string;
    contactName: string | null;
    number: string;
    title: string | null;
    amount: bigint;
    dueDate: CalendarDate | null;
  },
): InvoiceMailDraft {
  if (!preset) return draft;
  const fields: Record<string, string> = {
    取引先名: values.name,
    担当者名: values.contactName ?? "",
    書類番号: values.number,
    件名: values.title ?? "",
    金額: `${formatYen(values.amount)} 円`,
    期日: values.dueDate ? japaneseDate(values.dueDate) : "",
  };
  const expand = (template: string) =>
    template.replace(/\{\{([^{}]+)\}\}/g, (match, key: string) =>
      Object.hasOwn(fields, key) ? fields[key]! : match,
    );
  return {
    ...draft,
    subject: preset.subject ? expand(preset.subject) : draft.subject,
    text: preset.text ? expand(preset.text) : draft.text,
  };
}

function paymentInstructions(invoice: InvoiceMailSource, includeCard: boolean) {
  const facts: string[] = [];
  const methods = invoicePaymentInstructions(invoice);
  const bank = methods.bank ? invoice.issuer.bankAccount : null;
  if (bank) {
    const account = [
      bank.bankName,
      bank.branchName,
      bank.accountType ? BANK_ACCOUNT_TYPE_LABELS[bank.accountType] : null,
      bank.accountNumber,
    ].filter(Boolean);
    if (account.length > 0) facts.push(`お振込先：${account.join(" ")}`);
    if (bank.accountHolder) facts.push(`口座名義：${bank.accountHolder}`);
    if (bank.note) facts.push(bank.note);
  }
  if (methods.card && includeCard && !invoice.cardPaymentSkipped)
    facts.push(
      "カードでのお支払い",
      invoice.cardPaymentUrl ?? CARD_URL_TOKEN,
      cardPaymentNote(invoice.advances),
    );
  if (methods.directDebit) facts.push("お支払方法: 口座振替");
  if (invoice.docType === "invoice" && invoice.invoicePage && !invoice.invoicePage.stopped)
    facts.push(`お支払いの状況と領収書：${INVOICE_PAGE_URL_TOKEN}`);
  return facts;
}

export function buildInvoiceMailDraft(
  invoice: InvoiceMailSource,
  preset?: Parameters<typeof applyDocumentMailPreset>[1],
): InvoiceMailDraft {
  const typeLabel = INVOICE_DOC_TYPE_LABELS[invoice.docType];
  const reference = isDraftInvoiceNumber(invoice.number)
    ? typeLabel
    : `${typeLabel}（${invoiceNumberLabel(invoice.number)}）`;
  const issuer = invoice.issuer.name ?? "";
  const dueLabel = INVOICE_DUE_DATE_LABELS[invoice.docType];
  const amount =
    invoice.total - (invoice.advances ?? []).reduce((sum, a) => sum + BigInt(a.amount), 0n);
  const facts = [`${AMOUNT_LABELS[invoice.docType]}：¥ ${formatYen(amount)}（税込）`];
  if (dueLabel && invoice.dueDate) facts.push(`${dueLabel}：${japaneseDate(invoice.dueDate)}`);
  facts.push(
    ...paymentInstructions(invoice, !invoice.cardPaymentUrl || invoice.cardPaymentActive !== false),
  );
  const lines = [
    `${invoice.recipient.name} ご担当者様`,
    "",
    `いつもお世話になっております。${issuer ? `${issuer}です。` : ""}`,
    `${reference}をお送りします。添付の PDF をご確認ください。`,
    "",
    ...facts,
    "",
    "ご不明な点がありましたら、このメールにご返信ください。",
    "よろしくお願いいたします。",
    ...(issuer ? ["", issuer] : []),
  ];
  return applyDocumentMailPreset(
    {
      ...(invoice.recipient.cc?.length ? { cc: invoice.recipient.cc.join(", ") } : {}),
      to:
        invoice.recipient.email ??
        lastAddress(invoice.sentTo) ??
        lastAddress(invoice.lastPartnerSentTo ?? null) ??
        "",
      subject: `${reference}のご送付${issuer ? `｜${issuer}` : ""}`,
      text: `${lines.join("\n")}\n`,
    },
    preset,
    {
      name: invoice.recipient.name,
      contactName: invoice.recipient.contactName,
      title: invoice.title ?? null,
      number: isDraftInvoiceNumber(invoice.number)
        ? "{{書類番号}}"
        : invoiceNumberLabel(invoice.number),
      amount,
      dueDate: invoice.dueDate,
    },
  );
}

export function shouldRemind(
  detail: Pick<InvoiceDetail, "status" | "sentAt" | "overdue" | "balance">,
) {
  return (
    (detail.status === "sent" || detail.status === "issued") &&
    detail.sentAt !== null &&
    detail.overdue &&
    (detail.balance ?? 0n) > 0n
  );
}

/** 催促: the reminder uses the remaining balance after any partial payments. */
export function buildInvoiceReminderDraft(
  invoice: InvoiceMailSource & Pick<InvoiceDetail, "balance">,
): InvoiceMailDraft {
  const draft = buildInvoiceMailDraft(invoice);
  const number = invoiceNumberLabel(invoice.number);
  return {
    ...draft,
    subject: `請求書（${number}）のお支払いのご確認`,
    text: [
      `${invoice.recipient.name} ご担当者様`,
      "",
      `いつもお世話になっております。${invoice.issuer.name ? `${invoice.issuer.name}です。` : ""}`,
      `請求書（${number}）のお支払いについてご連絡いたしました。`,
      ...(invoice.dueDate ? [`お支払期限：${japaneseDate(invoice.dueDate)}`] : []),
      `未入金額：¥ ${formatYen(invoice.balance ?? 0n)}`,
      ...paymentInstructions(
        invoice,
        invoice.balance === invoiceCardAmount(invoice.total, invoice.advances) &&
          !!invoice.cardPaymentUrl &&
          !!invoice.cardPaymentActive &&
          !invoice.cardPaymentPaid,
      ),
      "",
      "お手数ですが、お支払いの状況をご確認いただけますでしょうか。",
      "行き違いでお支払い済みの場合はご容赦ください。",
      "よろしくお願いいたします。",
      ...(invoice.issuer.name ? ["", invoice.issuer.name] : []),
      "",
    ].join("\n"),
  };
}
