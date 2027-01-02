/** Remove comments and mask quoted properties before reading RFC 8601 method separators. */
function authenticationFields(value: string) {
  if (/[\r\n]/.test(value)) return null;
  let visible = "";
  let comments = 0;
  let quoted = false;
  let escaped = false;
  for (const character of value) {
    if (escaped) {
      escaped = false;
    } else if (comments > 0 || quoted) {
      if (character === "\\") escaped = true;
      else if (quoted && character === '"') quoted = false;
      else if (!quoted && character === "(") comments++;
      else if (!quoted && character === ")") comments--;
    } else if (character === "(") {
      comments = 1;
      visible += " ";
    } else if (character === '"') {
      quoted = true;
      visible += '"';
    } else if (character === ")" || character === "\\") {
      return null;
    } else {
      visible += character;
    }
  }
  if (comments || quoted || escaped) return null;
  return visible.split(";").map((field) => field.trim().toLowerCase());
}

/** The first field is prepended by our receiving MX. An SMTP caller cannot supply that field. */
export function authenticatedFrom(headers: readonly { key: string; value: string }[]) {
  const first = headers.find(({ key }) => key === "authentication-results")?.value;
  const fields = first && authenticationFields(first);
  if (!fields) return false;
  if (!/^mx\.cloudflare\.net(?:\s+1)?$/.test(fields[0] ?? "")) return false;
  const results = fields.filter((field) => /^dmarc\s*=/.test(field));
  return results.length === 1 && /^dmarc\s*=\s*pass(?:\s|$)/.test(results[0] ?? "");
}

/** Words that name a payment document. Any mail with one of them is about a payment nine times in ten. */
const DOCUMENT_WORDS =
  /領収(?:書|証|済)|レシート|請求書|インボイス|(?:支払|利用|購入|注文|取引|請求)(?:い)?(?:代金|金額|料金)?(?:の)?(?:明細|内訳)|\breceipts?\b|\binvoices?\b|\b(?:billing|payment) statements?\b/i;
/** Statements of an account. A notice that one can be seen online carries nothing: only with a file. */
const STATEMENT_WORDS = /入出金明細|口座明細|振込入金明細/;
const PAYMENT_WORDS =
  /支払(?:い|が|を|の)?(?:手続き?)?(?:が|を|の|に)?(?:完了|確認|確定|済|受け?付|受領|お知らせ|ご案内|ありがとう|成功)|(?:請求|支払|決済|利用|引き?落とし)(?:い)?(?:額|金額|料金|代金|内容|予定)?(?:の|が|を)?(?:お知らせ|ご案内|確定|完了|確認)|返金|\bpayments? (?:was |is |has been )?(?:confirm(?:ation|ed)|received|success(?:ful)?|processed|complete[d]?|details)\b|\b(?:for|of) your (?:payment|purchase)\b|\border (?:confirm(?:ation|ed)|acknowledge?ment|summary)\b|\brefund(?:s|ed)?\b|\b(?:has been|was|been) (?:funded|charged|billed|renewed)\b/i;
/** Words of an order or purchase. They need an amount beside them, so only a body is read for them. */
const ORDER_WORDS =
  /注文(?:番号|合計|金額|内容)|支払(?:い)?情報|\b(?:made a|your) purchase\b|\border (?:number|total)\b/i;
/** Failed payments and requests to change a card: nothing was paid. */
const FAILED =
  /支払(?:い)?方法.{0,12}(?:更新|変更|確認)|(?:支払|決済|引き?落とし)(?:い)?(?:が|に|を)?(?:失敗|エラー|できません)|payment (?:method|failed|failure|declined|unsuccessful)|unsuccessful payment|(?:failed|declined) payment/i;
const REMINDER = /支払(?:い)?のお願い|未決済|未払/;
const NOTICE =
  /発送のお知らせ|配送状況|お届け予定|配達完了|発送状況|出荷のお知らせ|広告|キャンペーン|セール|\b(?:shipped|out for delivery|delivered)\b/i;
const AMOUNT =
  /(?:[¥￥$€£]|&yen;|&#0*165;|&#x0*a5;|&euro;|&pound;|\b(?:JPY|USD|EUR|GBP)\b)\s*\d|\d\s*(?:円|(?:JPY|USD|EUR|GBP)\b)/i;
/** Enough of a long HTML mail to find a word and an amount. */
const BODY_LIMIT = 200_000;

export interface MailContent {
  contentType?: string;
  subject: string;
  text?: string;
  html?: string;
  attachments?: readonly {
    filename?: string | null;
    mimeType?: string;
    disposition?: string | null;
    related?: boolean;
  }[];
}

function isPaymentText(text: string) {
  return DOCUMENT_WORDS.test(text) || PAYMENT_WORDS.test(text);
}

function isExcludedSubject(subject: string) {
  return (
    FAILED.test(subject) ||
    NOTICE.test(subject) ||
    (REMINDER.test(subject) && !DOCUMENT_WORDS.test(subject))
  );
}

/** The subject alone says that something was paid, billed or refunded. */
export function isPaymentSubject(subject: string) {
  const text = subject.normalize("NFKC");
  return !isExcludedSubject(text) && isPaymentText(text);
}

/** Pictures placed in the body are decoration, not documents. */
function isDocumentFile(file: NonNullable<MailContent["attachments"]>[number]) {
  if (
    file.disposition === "inline" &&
    !file.filename?.trim() &&
    /^text\/plain$/i.test(file.mimeType ?? "")
  )
    return false;
  if (file.mimeType?.startsWith("image/") && (file.related || file.disposition === "inline"))
    return false;
  return (
    /^(?:application\/pdf|image\/|text\/csv|text\/plain)/i.test(file.mimeType ?? "") ||
    /\.(?:pdf|csv|txt|jpe?g|png|webp|heic)$/i.test(file.filename ?? "")
  );
}

/**
 * Whether an automatically forwarded mail goes to the application. Losing a receipt silently is
 * worse than keeping one mail too many: the reader sorts out notices, and the owner registers.
 * A payment word is enough in the subject; in the body it needs a file or an amount beside it.
 */
export function isPaymentMail({ subject, text = "", html = "", attachments = [] }: MailContent) {
  if (isPaymentSubject(subject)) return true;
  const files = attachments.filter(isDocumentFile);
  const markup = html
    .slice(0, BODY_LIMIT)
    .replace(/<style\b[^<>]*>[^<]*<\/style\s*>/gi, " ")
    .replace(/<[^<>]*>/g, " ");
  const body = `${text.slice(0, BODY_LIMIT)}\n${markup}`.normalize("NFKC");
  const names = files.map(({ filename }) => filename ?? "").join("\n");
  if (files.length > 0) {
    const all = `${subject}\n${names}\n${body}`.normalize("NFKC").replace(/_/g, " ");
    return isPaymentText(all) || STATEMENT_WORDS.test(all);
  }
  return (
    !isExcludedSubject(subject.normalize("NFKC")) &&
    (isPaymentText(body) || ORDER_WORDS.test(body)) &&
    AMOUNT.test(body)
  );
}

export function isDeliveryReport(contentType?: string) {
  return (
    /^\s*multipart\/report\s*;/i.test(contentType ?? "") &&
    /;\s*report-type\s*=\s*(?:"delivery-status"|delivery-status)\s*(?:;|$)/i.test(contentType ?? "")
  );
}

export type EnvelopeRejection =
  | "sender_missing"
  | "authentication_failed"
  | "unknown_address"
  | "manual_sender_not_registered"
  | "forwarder_mismatch"
  | "own_domain"
  | "not_payment";

export type EnvelopeRoute =
  | { kind: "verification" | "manual" | "automatic" | "delivery" }
  | { kind: null; reason: EnvelopeRejection };

export function classifyEnvelope(
  {
    recipient,
    from,
    authenticated,
    via,
    ...content
  }: { recipient: string; from?: string; authenticated: boolean; via?: string } & MailContent,
  config: {
    forwardAddress?: string;
    manualAddress?: string;
    forwarder?: string;
    manualSenders: readonly string[];
    /** The timestamp service (13-documents §4.3): its certificates carry no payment words. */
    timestampSender?: string;
  },
): EnvelopeRoute {
  const rejected = (reason: EnvelopeRejection): EnvelopeRoute => ({ kind: null, reason });
  if (!from) return rejected("sender_missing");
  if (!authenticated) return rejected("authentication_failed");
  const report = isDeliveryReport(content.contentType);
  if (report && recipient !== config.forwardAddress) return rejected("forwarder_mismatch");
  if (recipient === config.manualAddress) {
    return config.manualSenders.includes(from)
      ? { kind: "manual" }
      : rejected("manual_sender_not_registered");
  }
  if (recipient !== config.forwardAddress) return rejected("unknown_address");
  if (!report && from === "forwarding-noreply@google.com") return { kind: "verification" };
  const [forwarderUser, forwarderDomain] = (config.forwarder ?? "").split("@");
  const [envelopeUser, envelopeDomain] = (via ?? "").split("@");
  const deliveredByForwarder = Boolean(
    forwarderUser &&
    forwarderDomain &&
    envelopeDomain === forwarderDomain &&
    (envelopeUser === forwarderUser || envelopeUser?.startsWith(forwarderUser + "+caf_=")),
  );
  if (!deliveredByForwarder) return rejected("forwarder_mismatch");
  if (report)
    return /^(?:mailer-daemon|postmaster)@/i.test(from)
      ? { kind: "delivery" }
      : rejected("not_payment");
  // The application keeps these with their photo; they never become evidence.
  if (config.timestampSender && from === config.timestampSender) return { kind: "automatic" };
  // Receipts and refund notices we send to customers carry the same words, but they are sales.
  const senderDomain = from.slice(from.lastIndexOf("@") + 1);
  if (senderDomain === forwarderDomain || senderDomain.endsWith("." + forwarderDomain))
    return rejected("own_domain");
  return isPaymentMail(content) ? { kind: "automatic" } : rejected("not_payment");
}
