/**
 * タイムスタンプ (13-documents §4.3): which photos get one, how many requests may go out, and what
 * came back. One `document_timestamp` row is one request (or one certificate brought in without
 * one); rows are never deleted.
 */
import type { CalendarDate } from "@niho-finance/ledger";
import type { DocumentTimestampStatus, Prisma } from "./prisma";
import { appendAuditLog, type Db } from "./audit";
import { newId } from "./ids";
import { runInTransaction, type Tx } from "./transaction";

/** The service counts per month from the day of joining; 31 days can never exceed that. */
export const TIMESTAMP_WINDOW_DAYS = 31;
/** After this many refused sends in a row, a person has to look. */
export const TIMESTAMP_MAX_FAILURES = 3;
/** A certificate usually comes back within a minute. */
export const TIMESTAMP_OVERDUE_HOURS = 24;

/** The requests that may have used the month's allowance; while one exists, nothing is sent alone. */
const COUNTED: DocumentTimestampStatus[] = ["sending", "sent", "unknown", "verified", "rejected"];

const HOUR = 3_600_000;

export interface TimestampSettings {
  /** Photos put in on or after this day (JST). */
  from: CalendarDate;
  monthlyLimit: number;
}

/** Photos of paper that are kept and used for an expense. */
export function timestampTargetWhere(from: CalendarDate): Prisma.DocumentWhereInput {
  return {
    source: { in: ["camera", "upload"] },
    mime: { in: ["image/jpeg", "image/heic", "image/heif"] },
    kind: { in: ["receipt", "invoice_in"] },
    status: { not: "voided" },
    staging: null,
    discardedAt: null,
    mailAttachmentOnly: false,
    uploadedAt: { gte: new Date(`${from}T00:00:00+09:00`) },
    OR: [
      {
        links: {
          some: {
            OR: [{ journalEntry: { status: "posted" } }, { walletTransactionId: { not: null } }],
          },
        },
      },
      { expenseClaims: { some: { status: { not: "void" } } } },
      { expenseWaits: { some: { status: { not: "cancelled" } } } },
      { payableEntry: { status: "posted" } },
    ],
  };
}

export interface TimestampFile {
  documentId: string;
  storageKey: string;
  sha256: string;
  mime: string;
  uploadedAt: Date;
}

const fileSelect = {
  id: true,
  storageKey: true,
  sha256: true,
  mime: true,
  uploadedAt: true,
} satisfies Prisma.DocumentSelect;

function toFile(document: Prisma.DocumentGetPayload<{ select: typeof fileSelect }>): TimestampFile {
  const { id, ...file } = document;
  return { documentId: id, ...file };
}

/** The photos waiting for their first request (or for another try), oldest first. */
export async function listTimestampWaiting(db: Db, from: CalendarDate): Promise<TimestampFile[]> {
  const documents = await db.document.findMany({
    where: {
      ...timestampTargetWhere(from),
      timestamps: { none: { status: { in: COUNTED } } },
    },
    orderBy: [{ uploadedAt: "asc" }, { id: "asc" }],
    select: { ...fileSelect, _count: { select: { timestamps: true } } },
  });
  return documents
    .filter(({ _count }) => _count.timestamps < TIMESTAMP_MAX_FAILURES)
    .map(({ _count, ...document }) => toFile(document));
}

/** Requests counted against the month's allowance. */
export async function countTimestampRequests(db: Db, now: Date): Promise<number> {
  return db.documentTimestamp.count({
    where: {
      status: { in: COUNTED },
      requestedAt: { gt: new Date(now.getTime() - TIMESTAMP_WINDOW_DAYS * 24 * HOUR) },
    },
  });
}

export type TimestampState =
  "waiting" | "sent" | "overdue" | "unknown" | "failed" | "rejected" | "verified";

interface TimestampRow {
  status: DocumentTimestampStatus;
  requestedAt: Date;
}

/** What a document's rows say now; `rows` newest first, and at least one. */
export function timestampStateOf(rows: readonly TimestampRow[], now: Date): TimestampState {
  if (rows.some((row) => row.status === "verified")) return "verified";
  const latest = rows[0]!;
  const overdue = now.getTime() - latest.requestedAt.getTime() > TIMESTAMP_OVERDUE_HOURS * HOUR;
  switch (latest.status) {
    case "sending":
    case "sent":
      return overdue ? "overdue" : "sent";
    case "unknown":
      return "unknown";
    case "rejected":
      return "rejected";
    case "failed":
    case "verified":
      return latest.status;
  }
}

/** A person may ask again: nothing verified, and the last request will not come back by itself. */
export function canRequestAgain(state: TimestampState): boolean {
  return state === "overdue" || state === "unknown" || state === "failed" || state === "rejected";
}

export interface DocumentTimestampView {
  state: TimestampState;
  requestedAt: Date | null;
  stampedAt: Date | null;
  authority: string | null;
  expiresAt: Date | null;
  checkedAt: Date | null;
  problem: string | null;
  /** The certificate to show: the verified one, else the newest that arrived. */
  certificate: { id: string; key: string; sha256: string } | null;
}

const rowOrder = [{ requestedAt: "desc" }, { id: "desc" }] as const;

/**
 * The document's timestamp for the screens. `null`: it has none and is not waiting for one (the
 * section is not shown).
 */
export async function getDocumentTimestamp(
  db: Db,
  documentId: string,
  from: CalendarDate | null,
  now = new Date(),
): Promise<DocumentTimestampView | null> {
  const rows = await db.documentTimestamp.findMany({
    where: { documentId },
    orderBy: [...rowOrder],
  });
  const empty = {
    requestedAt: null,
    stampedAt: null,
    authority: null,
    expiresAt: null,
    checkedAt: null,
    problem: null,
    certificate: null,
  };
  if (!rows.length) {
    if (!from) return null;
    const waiting = await db.document.count({
      where: { ...timestampTargetWhere(from), id: documentId },
    });
    return waiting ? { state: "waiting", ...empty } : null;
  }
  const state = timestampStateOf(rows, now);
  const shown =
    rows.find((row) => row.status === "verified") ??
    rows.find((row) => row.certificateKey !== null) ??
    rows[0]!;
  return {
    state,
    requestedAt: rows[0]!.requestedAt,
    stampedAt: shown.stampedAt,
    authority: shown.authority,
    expiresAt: shown.expiresAt,
    checkedAt: shown.checkedAt,
    problem: state === "verified" ? null : rows[0]!.problem,
    certificate:
      shown.certificateKey && shown.certificateSha256
        ? { id: shown.id, key: shown.certificateKey, sha256: shown.certificateSha256 }
        : null,
  };
}

/** One request at a time decides what may go out: the allowance is shared by all photos. */
async function lockTimestamps(tx: Tx): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('document-timestamp'))::text AS "locked"`;
}

export type TimestampClaim =
  | { claimed: true; id: string; file: TimestampFile }
  | { claimed: false; reason: "not_target" | "quota" | "busy" };

/**
 * Takes one request from the allowance, before anything is sent. `again`: a person asks once more
 * (the last request did not come back, was refused or did not verify).
 */
export async function claimTimestampRequest(
  db: Db,
  documentId: string,
  options: TimestampSettings & { actor: string; now: Date; again?: boolean },
): Promise<TimestampClaim> {
  return runInTransaction(db, async (tx) => {
    await lockTimestamps(tx);
    const document = await tx.document.findFirst({
      where: { ...timestampTargetWhere(options.from), id: documentId },
      select: { ...fileSelect, timestamps: { orderBy: [...rowOrder] } },
    });
    if (!document) return { claimed: false, reason: "not_target" };
    const { timestamps, ...file } = document;
    if (timestamps.length) {
      const allowed = options.again
        ? canRequestAgain(timestampStateOf(timestamps, options.now))
        : timestamps.length < TIMESTAMP_MAX_FAILURES &&
          timestamps.every((row) => row.status === "failed");
      if (!allowed) return { claimed: false, reason: "busy" };
    }
    if ((await countTimestampRequests(tx, options.now)) >= options.monthlyLimit) {
      return { claimed: false, reason: "quota" };
    }
    const id = newId();
    await tx.documentTimestamp.create({
      data: {
        id,
        documentId,
        status: "sending",
        requestedBy: options.actor,
        requestedAt: options.now,
      },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "document.timestamp_request",
      entity: "document",
      entityId: documentId,
    });
    return { claimed: true, id, file: toFile(file) };
  });
}

/** What became of the mail. A certificate that already arrived is not overwritten. */
export async function recordTimestampSend(
  db: Db,
  id: string,
  outcome: "sent" | "failed" | "unknown",
  { actor, problem = null }: { actor: string; problem?: string | null },
): Promise<void> {
  await runInTransaction(db, async (tx) => {
    await lockTimestamps(tx);
    const row = await tx.documentTimestamp.findUnique({
      where: { id },
      select: { documentId: true, status: true },
    });
    if (row?.status !== "sending") return;
    await tx.documentTimestamp.update({ where: { id }, data: { status: outcome, problem } });
    await appendAuditLog(tx, {
      actor,
      action: "document.timestamp_send",
      entity: "document",
      entityId: row.documentId,
      before: { status: row.status },
      after: { status: outcome, problem },
    });
  });
}

/** The documents that hold one of these files (a certificate carries the file it stamped). */
export async function findTimestampedDocuments(
  db: Db,
  sha256s: readonly string[],
): Promise<{ id: string; sha256: string }[]> {
  return db.document.findMany({
    where: { sha256: { in: [...sha256s] }, status: { not: "voided" }, discardedAt: null },
    select: { id: true, sha256: true },
  });
}

export interface TimestampCertificate {
  key: string;
  sha256: string;
  byteSize: number;
}

export type TimestampResult =
  | { verified: true; stampedAt: Date; authority: string; expiresAt: Date }
  | { verified: false; problem: string };

function resultData(result: TimestampResult, now: Date) {
  return result.verified
    ? {
        status: "verified" as const,
        stampedAt: result.stampedAt,
        authority: result.authority,
        expiresAt: result.expiresAt,
        checkedAt: now,
        problem: null,
      }
    : {
        status: "rejected" as const,
        // What an earlier check read from the certificate no longer holds.
        stampedAt: null,
        authority: null,
        expiresAt: null,
        checkedAt: now,
        problem: result.problem,
      };
}

async function auditCheck(
  tx: Tx,
  documentId: string,
  actor: string,
  certificateSha256: string,
  result: TimestampResult,
) {
  await appendAuditLog(tx, {
    actor,
    action: "document.timestamp_verify",
    entity: "document",
    entityId: documentId,
    after: { certificateSha256, ...result },
  });
}

/**
 * Keeps a certificate that arrived (already stored). It answers the newest request that is still
 * open; a certificate without one gets a row of its own. The same certificate twice changes
 * nothing, and one that does not verify never replaces a verified one.
 */
export async function recordTimestampCertificate(
  db: Db,
  documentId: string,
  certificate: TimestampCertificate,
  result: TimestampResult,
  options: { actor: string; now: Date },
): Promise<"recorded" | "known" | "ignored"> {
  return runInTransaction(db, async (tx) => {
    await lockTimestamps(tx);
    const rows = await tx.documentTimestamp.findMany({
      where: { documentId },
      orderBy: [...rowOrder],
    });
    if (rows.some((row) => row.certificateSha256 === certificate.sha256)) return "known";
    if (!result.verified && rows.some((row) => row.status === "verified")) return "ignored";
    const open = rows.find((row) => ["sending", "sent", "unknown", "failed"].includes(row.status));
    const data = {
      ...resultData(result, options.now),
      certificateKey: certificate.key,
      certificateSha256: certificate.sha256,
      certificateSize: certificate.byteSize,
    };
    if (open) await tx.documentTimestamp.update({ where: { id: open.id }, data });
    else {
      await tx.documentTimestamp.create({
        data: {
          ...data,
          id: newId(),
          documentId,
          requestedBy: options.actor,
          requestedAt: options.now,
        },
      });
    }
    await auditCheck(tx, documentId, options.actor, certificate.sha256, result);
    return "recorded";
  });
}

/** 「もう一度確認する」: the result of verifying a kept certificate again. */
export async function recordTimestampCheck(
  db: Db,
  id: string,
  result: TimestampResult,
  options: { actor: string; now: Date },
): Promise<void> {
  await runInTransaction(db, async (tx) => {
    await lockTimestamps(tx);
    const row = await tx.documentTimestamp.update({
      where: { id },
      data: resultData(result, options.now),
      select: { documentId: true, certificateSha256: true },
    });
    await auditCheck(tx, row.documentId, options.actor, row.certificateSha256 ?? "", result);
  });
}

export type TimestampAttention =
  | {
      kind: "document";
      documentId: string;
      title: string | null;
      state: "overdue" | "unknown" | "failed" | "rejected";
      requestedAt: Date;
    }
  | { kind: "quota"; waiting: number };

/** What a person has to look at (要対応 › 記録). */
export async function listTimestampAttention(
  db: Db,
  settings: TimestampSettings,
  now: Date,
): Promise<TimestampAttention[]> {
  const documents = await db.document.findMany({
    where: {
      status: { not: "voided" },
      timestamps: { some: {}, none: { status: "verified" } },
    },
    orderBy: [{ uploadedAt: "asc" }, { id: "asc" }],
    select: { id: true, originalName: true, timestamps: { orderBy: [...rowOrder] } },
  });
  const items: TimestampAttention[] = [];
  for (const { id, originalName, timestamps } of documents) {
    const state = timestampStateOf(timestamps, now);
    if (state === "sent" || state === "waiting" || state === "verified") continue;
    // A refused send is retried by itself until it has failed this often.
    const retried =
      state === "failed" &&
      timestamps.length < TIMESTAMP_MAX_FAILURES &&
      timestamps.every((row) => row.status === "failed");
    if (retried) continue;
    items.push({
      kind: "document",
      documentId: id,
      title: originalName,
      state,
      requestedAt: timestamps[0]!.requestedAt,
    });
  }
  if ((await countTimestampRequests(db, now)) >= settings.monthlyLimit) {
    const waiting = (await listTimestampWaiting(db, settings.from)).length;
    if (waiting) items.push({ kind: "quota", waiting });
  }
  return items;
}
