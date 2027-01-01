/**
 * The certificates that come back by mail (13-documents §4.3). A mail from the service, or one that
 * carries a certificate of a photo of ours, is never imported as evidence.
 */
import { findTimestampedDocuments, recordTimestampCertificate, type Db } from "@niho-finance/db";
import PostalMime from "postal-mime";
import { logEvent } from "@/lib/log";
import { sha256Hex } from "@niho-finance/storage/save";
import { StoredFileExistsError, type DocumentStorage } from "@niho-finance/storage/types";
import type { TimestampConfig } from "./config";
import { hasDocumentTimestamp, readEmbeddedHashes, verifyTimestampCertificate } from "./verify";

const MIME_OPTIONS = {
  maxNestingDepth: 20,
  maxHeadersSize: 64 * 1024,
  maxPartCount: 200,
  forceRfc822Attachments: true,
};

async function storeCertificate(storage: DocumentStorage, pdf: Uint8Array) {
  const sha256 = sha256Hex(pdf);
  const key = `documents/timestamp/${sha256}.pdf`;
  try {
    await storage.write(key, pdf, "application/pdf");
  } catch (error) {
    if (
      !(error instanceof StoredFileExistsError) ||
      sha256Hex(await storage.read(key)) !== sha256
    ) {
      throw error;
    }
  }
  return { key, sha256, byteSize: pdf.byteLength };
}

/** The files the certificate carries; a PDF that cannot be read is not one of ours. */
async function embeddedHashes(pdf: Uint8Array): Promise<string[]> {
  try {
    return await readEmbeddedHashes(pdf);
  } catch {
    return [];
  }
}

/** Keeps a certificate for every photo of ours that it carries. Returns how many there were. */
async function takeCertificate(
  db: Db,
  storage: DocumentStorage,
  pdf: Uint8Array,
  actor: string,
  now: Date,
): Promise<number> {
  const hashes = await embeddedHashes(pdf);
  const documents = hashes.length ? await findTimestampedDocuments(db, hashes) : [];
  for (const document of documents) {
    const result = await verifyTimestampCertificate(pdf, document.sha256);
    const certificate = await storeCertificate(storage, pdf);
    await recordTimestampCertificate(db, document.id, certificate, result, { actor, now });
    if (!result.verified) {
      logEvent("WARNING", "document.timestamp_rejected", { documentId: document.id });
    }
  }
  return documents.length;
}

/**
 * `null`: not a timestamp mail, so it is imported as evidence as usual. Otherwise it is done with,
 * whether or not a certificate was in it (the service also sends guides).
 */
export async function takeTimestampMail(
  db: Db,
  storage: DocumentStorage,
  raw: Uint8Array,
  channel: "automatic" | "manual",
  { config, actor, now = new Date() }: { config: TimestampConfig; actor: string; now?: Date },
): Promise<{ certificates: number } | null> {
  const envelope = await PostalMime.parse(raw, MIME_OPTIONS);
  // Gmail's “forward as attachment” wraps the original in a single RFC 822 part.
  const [forwarded, ...others] = envelope.attachments.filter(
    ({ mimeType }) => mimeType === "message/rfc822",
  );
  const original =
    channel === "manual" && forwarded?.content && !others.length
      ? await PostalMime.parse(forwarded.content, MIME_OPTIONS)
      : null;
  const fromService = (original ?? envelope).from?.address?.toLowerCase() === config.address;
  let certificates = 0;
  for (const { content } of [...envelope.attachments, ...(original?.attachments ?? [])]) {
    const bytes =
      typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
    if (hasDocumentTimestamp(bytes)) {
      certificates += await takeCertificate(db, storage, bytes, actor, now);
    }
  }
  if (!fromService && !certificates) return null;
  if (!certificates) logEvent("INFO", "document.timestamp_mail_without_certificate");
  return { certificates };
}
