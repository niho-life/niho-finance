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

const DELIVERY =
  /発送のお知らせ|配送状況|お届け予定|配達完了|注文受付|注文の確認|発送状況|出荷のお知らせ|広告|キャンペーン/;
const PAYMENT =
  /領収書|支払(?:い)?明細|適格請求書|請求書|領収証|(?:お)?支払(?:い|が)?(?:を|の)?(?:完了|確認|確定|済|お知らせ|ご案内)|決済(?:完了|確認)|返金(?:完了|明細)|\breceipt\b|\binvoice\b|\bpayment (?:confirmation|received|successful)\b|\brefund (?:issued|confirmation)\b/i;
const FAILED =
  /支払(?:い)?方法.{0,12}(?:更新|変更)|決済(?:失敗|エラー)|payment (?:failed|declined)|支払(?:い)?のお願い|未決済/i;

export function isPaymentSubject(subject: string) {
  const text = subject.normalize("NFKC");
  return !DELIVERY.test(text) && !FAILED.test(text) && PAYMENT.test(text);
}

export function classifyEnvelope(
  {
    recipient,
    from,
    subject,
    authenticated,
    via,
  }: { recipient: string; from?: string; subject: string; authenticated: boolean; via?: string },
  config: {
    forwardAddress?: string;
    manualAddress?: string;
    forwarder?: string;
    manualSenders: readonly string[];
  },
) {
  if (!authenticated || !from) return null;
  if (recipient === config.forwardAddress && from === "forwarding-noreply@google.com")
    return "verification";
  if (recipient === config.manualAddress && config.manualSenders.includes(from)) return "manual";
  const [forwarderUser, forwarderDomain] = (config.forwarder ?? "").split("@");
  const [envelopeUser, envelopeDomain] = (via ?? "").split("@");
  const deliveredByForwarder = Boolean(
    forwarderUser &&
    forwarderDomain &&
    envelopeDomain === forwarderDomain &&
    (envelopeUser === forwarderUser || envelopeUser?.startsWith(forwarderUser + "+caf_=")),
  );
  if (recipient === config.forwardAddress && deliveredByForwarder && isPaymentSubject(subject))
    return "automatic";
  return null;
}
