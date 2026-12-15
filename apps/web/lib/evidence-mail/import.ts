import {
  appendAuditLog,
  attachEmailDocument,
  findDocumentBySha256,
  registerDocument,
  runInTransaction,
  toDbDate,
  todayInJapan,
  type Db,
  type DocumentRegisterInput,
} from "@niho-finance/db";
import { DOCUMENT_MAX_BYTES, extensionForMime, normalizeDocumentMime } from "@niho-finance/ledger";
import {
  isMailReadableMime,
  MAIL_READING_MAX_BYTES,
  MAIL_READING_MAX_FILES,
  MAX_IMAGE_BYTES,
} from "@niho-finance/reader";
import PostalMime from "postal-mime";
import { matchesDeclaredMime, sniffDocumentMime } from "@/lib/storage/mime";
import { sha256Hex } from "@/lib/storage/save";
import { StoredFileExistsError, type DocumentStorage } from "@/lib/storage/types";

import { evidenceMailDomains } from "./domains";

const TEXT_LIMIT = 6_000;
export type EvidenceMailChannel = "automatic" | "manual";
type StagedOriginal = DocumentRegisterInput & { sha256: string; byteSize: number; mime: string };

function clean(text: string, limit: number) {
  return (
    text
      // eslint-disable-next-line no-control-regex -- MIME headers and previews may contain binary controls
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
      .trim()
      .slice(0, limit)
      .replace(/[\uD800-\uDBFF]$/, "")
  );
}

/** Inline PDFs can be receipts; related inline images are usually body decoration. */
export function isInlineDecorativeImage(input: {
  mime: string | null;
  related?: boolean;
  disposition: string | null | undefined;
}) {
  return (
    input.mime?.startsWith("image/") === true && (input.related || input.disposition === "inline")
  );
}

async function stageOriginal(
  db: Db,
  storage: DocumentStorage,
  content: { bytes: Uint8Array; mime: string; name: string; kind: "other" | "receipt" },
): Promise<StagedOriginal | null> {
  const { bytes, mime, kind } = content;
  const sha256 = sha256Hex(bytes);
  const original = await findDocumentBySha256(db, sha256);
  if (!original && kind === "receipt") {
    // An invalidated receipt is never silently put back in the inbox by email.
    const invalidated = await db.document.findFirst({
      where: { sha256, status: "voided" },
      select: { id: true },
    });
    if (invalidated) return null;
  }
  const storageKey = `documents/email/${sha256}.${extensionForMime(mime)}`;
  try {
    await storage.write(storageKey, bytes, mime);
  } catch (error) {
    if (
      !(error instanceof StoredFileExistsError) ||
      sha256Hex(await storage.read(storageKey)) !== sha256
    )
      throw error;
  }
  return {
    storageKey,
    sha256,
    mime,
    byteSize: bytes.byteLength,
    originalName: content.name,
    source: "email",
    kind,
  };
}

async function previousResult(db: Db, messageKey: string) {
  const previous = await db.documentEmail.findUnique({
    where: { messageKey },
    select: {
      documentId: true,
      readAsMessage: true,
      attachments: { select: { document: { select: { id: true, mime: true } } } },
    },
  });
  return (
    previous && {
      id: previous.documentId,
      readAsMessage: previous.readAsMessage,
      attachments: previous.attachments.map(({ document }) => document),
      duplicate: true,
    }
  );
}

export async function importEvidenceEmail(
  db: Db,
  storage: DocumentStorage,
  raw: Uint8Array,
  channel: EvidenceMailChannel,
  actor: string,
) {
  if (!raw.byteLength || raw.byteLength > DOCUMENT_MAX_BYTES)
    throw new Error("証憑メールの容量が範囲外です");
  const mimeOptions = {
    maxNestingDepth: 20,
    maxHeadersSize: 64 * 1024,
    maxPartCount: 200,
    forceRfc822Attachments: true,
  };
  const envelope = await PostalMime.parse(raw, mimeOptions);
  // Gmail's “forward as attachment” wraps the original in a single RFC 822 part.
  const forwarded = envelope.attachments.filter(({ mimeType }) => mimeType === "message/rfc822");
  const forwardedContent = forwarded[0]?.content;
  const originalMessage =
    channel === "manual" && forwarded.length === 1 && forwardedContent
      ? await PostalMime.parse(forwardedContent, mimeOptions)
      : null;
  const message = originalMessage ?? envelope;
  const from = message.from?.address?.toLowerCase();
  if (!from) throw new Error("証憑メールの送信元を確認できません");
  const messageId = message.messageId?.trim();
  const messageKey =
    messageId && /^<[^<>\s]{1,512}>$/.test(messageId)
      ? sha256Hex(Buffer.from(`${from}\n${messageId}`))
      : sha256Hex(raw);
  const subject = clean(message.subject || "領収書メール", 190).replace(/[\r\n]/g, " ");
  // The application renders only text. HTML anchors are detected independently of the preview.
  const html = message.html ?? "";
  const fallback = html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\/(?:p|li|div|tr)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&yen;", "¥")
    .replaceAll("&amp;", "&");
  const text = clean(message.text || fallback, TEXT_LIMIT);
  const { senderDomain, linkDomains } = evidenceMailDomains(from, text, html);
  const sentAt = message.date ? new Date(message.date) : null;
  const receivedOn = toDbDate(
    todayInJapan(sentAt && Number.isFinite(sentAt.getTime()) ? sentAt : undefined),
  );
  const alreadyImported = await previousResult(db, messageKey);
  if (alreadyImported) return alreadyImported;
  const original = await stageOriginal(db, storage, {
    bytes: raw,
    mime: "message/rfc822",
    name: subject + ".eml",
    kind: "other",
  });
  if (!original) throw new Error("メール原本を準備できませんでした");
  const stagedFiles = new Map<string, StagedOriginal>();
  let skippedAttachments = 0;
  for (const attachment of originalMessage
    ? [...message.attachments, ...envelope.attachments.filter((part) => part !== forwarded[0])]
    : message.attachments) {
    const mime = normalizeDocumentMime(attachment.mimeType, attachment.filename);
    const bytes =
      typeof attachment.content === "string"
        ? new TextEncoder().encode(attachment.content)
        : new Uint8Array(attachment.content);
    if (
      !mime ||
      bytes.byteLength > DOCUMENT_MAX_BYTES ||
      !matchesDeclaredMime(mime, sniffDocumentMime(bytes))
    ) {
      skippedAttachments++;
      continue;
    }
    const staged = await stageOriginal(db, storage, {
      bytes,
      mime,
      kind: "receipt",
      name: clean(attachment.filename ?? `添付.${extensionForMime(mime)}`, 200),
    });
    if (staged) stagedFiles.set(staged.sha256, staged);
    else skippedAttachments++;
  }

  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`evidence-mail:${messageKey}`}))::text AS "locked"`;
    const previous = await previousResult(tx, messageKey);
    if (previous) return previous;
    const {
      document: { id },
    } = await registerDocument(tx, original, { actor });
    const attachments = new Map<string, { id: string; mime: string }>();
    for (const staged of stagedFiles.values()) {
      const { document: file } = await registerDocument(tx, staged, { actor });
      attachments.set(file.id, { id: file.id, mime: file.mime });
    }
    const originals = [...stagedFiles.values()];
    const readableOriginals = originals.filter(
      (file) =>
        isMailReadableMime(file.mime) &&
        (!file.mime.startsWith("image/") || file.byteSize <= MAX_IMAGE_BYTES),
    );
    const readAsMessage =
      readableOriginals.length === originals.length &&
      readableOriginals.length <= MAIL_READING_MAX_FILES &&
      readableOriginals.reduce((size, file) => size + file.byteSize, 0) <= MAIL_READING_MAX_BYTES;
    await tx.documentEmail.create({
      data: {
        documentId: id,
        messageKey,
        previewText: text,
        subject,
        sender: clean(
          [message.from?.name, from].filter(Boolean).join(" <") +
            (message.from?.name && from ? ">" : ""),
          300,
        ),
        senderDomain,
        sentAt: sentAt && Number.isFinite(sentAt.getTime()) ? sentAt : null,
        linkDomains,
        receivedOn,
        readAsMessage,
        needsOriginal: !attachments.size && (linkDomains.length > 0 || skippedAttachments > 0),
        skippedAttachments,
      },
    });
    for (const file of attachments.values()) await attachEmailDocument(tx, id, file.id, actor);
    await appendAuditLog(tx, {
      entity: "document",
      entityId: id,
      actor,
      action: "document.email_received",
      after: { channel, attachmentCount: attachments.size, skippedAttachments },
    });
    return { id, readAsMessage, attachments: [...attachments.values()], duplicate: false };
  });
}
