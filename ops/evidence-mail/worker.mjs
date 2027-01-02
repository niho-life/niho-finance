import PostalMime from "postal-mime";
import { readDeliveryReport } from "./delivery-report.ts";
import { authenticatedFrom, classifyEnvelope } from "./policy.ts";

// Keep the receiver's raw MIME limit aligned with the app's DOCUMENT_MAX_BYTES.
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_ATTEMPTS = 3;
const ID = /^[a-f0-9]{64}$/;
const NO_STORE = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };

async function digest(text) {
  const data = typeof text === "string" ? new TextEncoder().encode(text) : text;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

async function isAuthorized(request, token) {
  const authorization = request.headers.get("authorization") ?? "";
  if (!token || token.length < 32 || !authorization.startsWith("Bearer ")) return false;
  const [provided, expected] = await Promise.all([digest(authorization.slice(7)), digest(token)]);
  return crypto.subtle.timingSafeEqual(provided, expected);
}

export default {
  async email(message, env) {
    if (message.rawSize > MAX_BYTES) {
      message.setReject("Message too large. Upload the original document in the application.");
      return;
    }
    const raw = await new Response(message.raw).arrayBuffer();
    const mail = await PostalMime.parse(raw, { maxNestingDepth: 20, maxHeadersSize: 64 * 1024 });
    const recipient = message.to.toLowerCase();
    const from = mail.from?.address?.toLowerCase();
    const manualAddress = env.MANUAL_ADDRESS?.toLowerCase();
    const forwardAddress = env.FORWARD_ADDRESS?.toLowerCase();
    const manualSenders = (env.MANUAL_SENDERS ?? "")
      .toLowerCase()
      .split(",")
      .map((sender) => sender.trim());
    const authenticated = authenticatedFrom(mail.headers);
    const route = classifyEnvelope(
      {
        recipient,
        from,
        contentType: mail.headers.find(({ key }) => key === "content-type")?.value,
        subject: mail.subject ?? "",
        text: mail.text,
        html: mail.html,
        attachments: mail.attachments,
        via: message.from.toLowerCase(),
        authenticated,
      },
      {
        forwardAddress,
        manualAddress,
        forwarder: env.FORWARDER?.toLowerCase(),
        manualSenders,
        timestampSender: env.TIMESTAMP_SENDER?.toLowerCase(),
      },
    );
    // Logs name the reason and the sender's domain, never an address, a subject or a body.
    const senderDomain = from?.slice(from.lastIndexOf("@") + 1) ?? null;
    if (!route.kind) {
      const results = mail.headers.find(({ key }) => key === "authentication-results")?.value;
      console.warn("evidence_mail_route_rejected", {
        reason: route.reason,
        senderDomain,
        manualAddress: recipient === manualAddress,
        forwardAddress: recipient === forwardAddress,
        allowedManualSender: Boolean(from && manualSenders.includes(from)),
        hasAuthentication: Boolean(results),
        mxAuthentication: /^mx\.cloudflare\.net\b/i.test(results ?? ""),
        dmarc:
          results?.match(/\bdmarc\s*=\s*(pass|fail|none|temperror|permerror)\b/i)?.[1] ?? "unknown",
        authenticated,
      });
      // A malformed/non-receipt automatic copy must not bounce back into the user's Gmail.
      if (recipient !== forwardAddress) {
        message.setReject("This message does not match an authorized evidence route.");
      }
      return;
    }
    let payload = raw;
    if (route.kind === "delivery") {
      const report = readDeliveryReport(new Uint8Array(raw));
      if (!report || !report.recipients.some(({ action }) => action === "failed")) {
        console.info("customer_mail_ignored", { count: 1 });
        return;
      }
      payload = new TextEncoder().encode(JSON.stringify(report));
    }
    const id = Array.from(await digest(payload), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
    const prefix = route.kind === "verification" ? "verification/" : "pending/";
    await env.INBOX.put(prefix + id, payload, {
      customMetadata: { kind: route.kind },
      onlyIf: { etagDoesNotMatch: "*" },
    });
    console.info("evidence_mail_accepted", { route: route.kind, senderDomain });
  },

  async fetch(request, env) {
    if (!(await isAuthorized(request, env.INGEST_TOKEN)))
      return new Response(null, { status: 404, headers: NO_STORE });
    const path = new URL(request.url).pathname;
    if (path === "/pending" && request.method === "GET") {
      // Completed objects are removed. Every poll handles a bounded prefix of this queue.
      const listed = await env.INBOX.list({ prefix: "pending/", limit: 12 });
      return Response.json(
        listed.objects.map(({ key }) => key.slice("pending/".length)).filter((key) => ID.test(key)),
        { headers: NO_STORE },
      );
    }
    const match = /^\/pending\/([a-f0-9]{64})(\/retry)?$/.exec(path);
    if (!match) return new Response(null, { status: 404, headers: NO_STORE });
    const [, key, retry] = match;
    const pendingKey = "pending/" + key;
    if (retry) {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: NO_STORE });
      const object = await env.INBOX.get(pendingKey);
      if (!object) return new Response(null, { status: 404, headers: NO_STORE });
      const attempts = Number(object.customMetadata?.attempts ?? "0") + 1;
      const metadata = { ...object.customMetadata, attempts: String(attempts) };
      if (attempts >= MAX_ATTEMPTS && metadata.kind === "delivery") {
        await env.INBOX.delete(pendingKey);
        return Response.json({ quarantined: false }, { headers: NO_STORE });
      }
      if (attempts >= MAX_ATTEMPTS) {
        await env.INBOX.put("failed/" + key, object.body, { customMetadata: metadata });
        await env.INBOX.delete(pendingKey);
        return Response.json({ quarantined: true }, { headers: NO_STORE });
      }
      await env.INBOX.put(pendingKey, object.body, { customMetadata: metadata });
      return Response.json({ quarantined: false }, { headers: NO_STORE });
    }
    if (request.method === "DELETE") {
      await env.INBOX.delete(pendingKey);
      return new Response(null, { status: 204, headers: NO_STORE });
    }
    if (request.method !== "GET") return new Response(null, { status: 405, headers: NO_STORE });
    const object = await env.INBOX.get(pendingKey);
    if (!object) return new Response(null, { status: 404, headers: NO_STORE });
    return new Response(object.body, {
      headers: {
        ...NO_STORE,
        "content-type": "application/octet-stream",
        "content-length": String(object.size),
        "x-evidence-mail-channel": object.customMetadata?.kind ?? "",
      },
    });
  },
};
