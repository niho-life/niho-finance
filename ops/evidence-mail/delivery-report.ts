interface DeliveryReport {
  deliveryId: string | null;
  messageId: string | null;
  recipients: { address: string; status: string; action: string }[];
}

function headers(block: string) {
  const fields = new Map<string, string>();
  for (const line of block.replace(/\n[ \t]+/g, " ").split("\n")) {
    const colon = line.indexOf(":");
    if (colon < 1) continue;
    const key = line.slice(0, colon).toLowerCase();
    if (
      fields.has(key) &&
      [
        "message-id",
        "x-delivery-id",
        "content-type",
        "action",
        "status",
        "final-recipient",
      ].includes(key)
    )
      throw new Error("Duplicate report field");
    fields.set(key, line.slice(colon + 1).trim());
  }
  return fields;
}

function splitPart(part: string) {
  const end = part.indexOf("\n\n");
  if (end < 0) throw new Error("Missing MIME body");
  return { fields: headers(part.slice(0, end)), body: part.slice(end + 2) };
}

function decode(body: string, encoding?: string) {
  if (encoding?.toLowerCase() === "base64") return atob(body).replace(/\r\n?/g, "\n");
  if (encoding?.toLowerCase() === "quoted-printable")
    return body
      .replace(/=\n/g, "")
      .replace(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return body;
}

/** Only direct parts of the report count. Never look for identifiers in the human-readable text. */
export function readDeliveryReport(raw: Uint8Array): DeliveryReport | null {
  try {
    const { fields, body } = splitPart(new TextDecoder().decode(raw).replace(/\r\n?/g, "\n"));
    const type = fields.get("content-type") ?? "";
    if (
      !/^multipart\/report\s*;/i.test(type) ||
      !/;\s*report-type\s*=\s*(?:"delivery-status"|delivery-status)\s*(?:;|$)/i.test(type)
    )
      return null;
    const boundary = /;\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(type);
    const token = boundary?.[1] ?? boundary?.[2];
    if (!token || token.length > 70) return null;
    const marker = "--" + token;
    const parts: string[] = [];
    let start = -1;
    let closed = false;
    let offset = 0;
    for (const line of body.split("\n")) {
      const current = offset;
      offset += line.length + 1;
      const delimiter = line.trimEnd();
      if (delimiter !== marker && delimiter !== marker + "--") continue;
      if (start >= 0) parts.push(body.slice(start, current));
      if (delimiter === marker + "--") {
        closed = true;
        break;
      }
      start = offset;
    }
    if (!closed) return null;
    let original: Map<string, string> | undefined;
    let status: string | undefined;
    for (const part of parts) {
      const { fields, body } = splitPart(part);
      const mime = fields.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      const encoding = fields.get("content-transfer-encoding");
      if (mime === "message/delivery-status") {
        if (status !== undefined) return null;
        status = decode(body, encoding);
      } else if (mime === "message/rfc822" || mime === "text/rfc822-headers") {
        if (original) return null;
        original = headers(decode(body, encoding).split("\n\n", 1)[0]!);
      }
    }
    if (!original || !status) return null;
    const deliveryId = original.get("x-delivery-id") ?? null;
    const messageId = original.get("message-id")?.replace(/^<|>$/g, "") ?? null;
    if (deliveryId === "" || (!deliveryId && !messageId)) return null;
    const recipients: DeliveryReport["recipients"] = [];
    for (const block of status.split(/\n[ \t]*\n/)) {
      const fields = headers(block);
      const address = (fields.get("final-recipient") ?? fields.get("original-recipient"))
        ?.replace(/^rfc822\s*;\s*/i, "")
        .replace(/^<|>$/g, "");
      const action = fields.get("action")?.toLowerCase();
      const code = fields.get("status");
      if (address && action && code && /^[245]\.\d{1,3}\.\d{1,3}$/.test(code))
        recipients.push({ address, action, status: code });
    }
    return { deliveryId, messageId, recipients };
  } catch {
    return null;
  }
}
