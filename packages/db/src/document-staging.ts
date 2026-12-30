/**
 * 仮置きと取り消し (13-documents §4.2). A photo from the screens stays staged until something uses it;
 * the database triggers move it to `keeping` in the transaction that uses it, so nothing here asks
 * whether a document is in use before a cancel: `staged` already says so.
 */
import { SOURCE_KIND_LABELS, type CalendarDate, type Money } from "@niho-finance/ledger";
import { Prisma } from "./prisma";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate } from "./dates";
import { DOCUMENT_CONTENT_FIELDS } from "./document-content";
import { voidDocument } from "./documents";
import { getJournalEntryDetail, voidJournalEntryWithOpenDate } from "./entries";
import { SettingsError } from "./errors";
import { cancelExpenseWait } from "./expense-waits";
import { ACTIVE_PAYMENT_REQUESTS } from "./payment-request-identity";
import type { WriteOptions } from "./settings";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

const NOT_FOUND = "証憑が見つかりません。画面を読み込み直してください";
const DISCARD_REASON = "登録前に取り消し";

/** Photos a person takes of paper (13 §4.2). A PNG is mostly a screenshot, which must be kept. */
const STAGED_MIMES: ReadonlySet<string> = new Set(["image/jpeg", "image/heic", "image/heif"]);

/** Whether a file from the screens is staged first: the one rule of `prepare` and `complete`. */
export function isStagedUpload(file: {
  source: string;
  mime: string;
  mailAttachmentOnly?: boolean;
  /** A replacement, or an original asked for by a mail: used from the start. */
  replacesEvidence?: boolean;
}): boolean {
  return (
    (file.source === "camera" || file.source === "upload") &&
    STAGED_MIMES.has(file.mime) &&
    !file.mailAttachmentOnly &&
    !file.replacesEvidence
  );
}

/**
 * Serializes what happens to one stored file before a document has its key: registering it, and
 * deleting a staged photo that no document took.
 */
export async function lockStorageKey(tx: Tx, key: string): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`storage:${key}`}, 0))::text AS "locked"`;
}

/** Runs `remove` only while no document has the key (and none can take it meanwhile). */
export async function removeIfUnregistered(
  db: Db,
  key: string,
  remove: () => Promise<void>,
): Promise<boolean> {
  return runInTransaction(db, async (tx) => {
    await lockStorageKey(tx, key);
    if (await tx.document.count({ where: { storageKey: key } })) return false;
    await remove();
    return true;
  });
}

/**
 * Keeps a photo that the server got again from somewhere else (an employee, NIHO app): what refers
 * to it then need not be a foreign key (`niho_app_record`), so no trigger would see the use.
 */
export async function keepStagedDocument(db: Db, documentId: string): Promise<void> {
  await db.document.updateMany({
    where: { id: documentId, staging: "staged" },
    data: { staging: "keeping" },
  });
}

// ---------------------------------------------------------------------------
// 登録前の取り消し
// ---------------------------------------------------------------------------

const JSON_FIELDS: ReadonlySet<string> = new Set(["extraction", "splitSuggestion"]);

const EMPTY_CONTENT: Prisma.DocumentUncheckedUpdateInput = Object.fromEntries(
  DOCUMENT_CONTENT_FIELDS.map((field) => [field, JSON_FIELDS.has(field) ? Prisma.DbNull : null]),
);

/**
 * Cancels a photo that nothing has used: what was read from it is emptied here, the photo is deleted
 * by the caller after the commit (or by the job, §4.2). Only the ID, the time and the person stay.
 * Cancelling twice changes nothing.
 */
export async function discardStagedDocument(
  db: Db,
  documentId: string,
  options: WriteOptions,
): Promise<void> {
  await runInTransaction(db, async (tx) => {
    // Waits for whatever is using the photo right now, then sees `keeping`.
    const [row] = await tx.$queryRaw<{ staging: string | null; discarded: boolean }[]>`
      SELECT "staging"::text AS "staging", "discarded_at" IS NOT NULL AS "discarded"
        FROM "document" WHERE "id" = ${documentId} FOR UPDATE`;
    if (!row) throw new SettingsError(NOT_FOUND);
    if (row.discarded) return;
    if (row.staging !== "staged") {
      throw new SettingsError(
        "この証憑は登録に使ったか、保管しています。写真は消せないので、「無効にする」で残してください",
      );
    }
    const now = new Date();
    await tx.document.update({
      where: { id: documentId },
      data: {
        ...EMPTY_CONTENT,
        status: "voided",
        voidedAt: now,
        voidReason: DISCARD_REASON,
        discardedAt: now,
        staging: "discarding",
        // A reading under way finds its lease gone (`recordDocumentReading` drops the result).
        autoReadQueuedAt: null,
        autoReadError: null,
        readLeaseId: null,
        readLeaseUntil: null,
        autoReadReservation: null,
      },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "document.discard",
      entity: "document",
      entityId: documentId,
    });
  });
}

// ---------------------------------------------------------------------------
// 写真の移動と削除の記録
// ---------------------------------------------------------------------------

const stagedFileSelect = {
  id: true,
  storageKey: true,
  sha256: true,
  mime: true,
  staging: true,
} satisfies Prisma.DocumentSelect;

export type StagedFile = Prisma.DocumentGetPayload<{ select: typeof stagedFileSelect }>;

/** The photos to copy to the evidence bucket (`keeping`) or to delete (`discarding`), oldest first. */
export async function listStagedFiles(
  db: Db,
  staging: "keeping" | "discarding",
  limit: number,
): Promise<StagedFile[]> {
  return db.document.findMany({
    where: { staging },
    orderBy: [{ uploadedAt: "asc" }, { id: "asc" }],
    take: limit,
    select: stagedFileSelect,
  });
}

/** One document's photo, as `listStagedFiles` gives it. */
export async function getStagedFile(db: Db, documentId: string): Promise<StagedFile | null> {
  return db.document.findUnique({ where: { id: documentId }, select: stagedFileSelect });
}

/**
 * The photo is in the evidence bucket (the caller has checked the copy) and no longer staged. From
 * here the items are part of the record: `document.keep` writes all of them.
 */
export async function recordKeptDocument(db: Db, documentId: string, options: WriteOptions) {
  await runInTransaction(db, async (tx) => {
    const kept = await tx.document.updateMany({
      where: { id: documentId, staging: "keeping" },
      data: { staging: null },
    });
    if (kept.count === 0) return;
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "document.keep",
      entity: "document",
      entityId: documentId,
      // The thumbnail can be made again from the photo.
      after: await tx.document.findUniqueOrThrow({
        where: { id: documentId },
        omit: { thumbnail: true },
      }),
    });
  });
}

/** The photo of a cancelled document is deleted. */
export async function recordDiscardedFile(db: Db, documentId: string): Promise<void> {
  await db.document.updateMany({
    where: { id: documentId, staging: "discarding" },
    data: { staging: null },
  });
}

/** Whether the document was cancelled before use (a reading under way stops without a failure). */
export async function isDocumentDiscarded(db: Db, documentId: string): Promise<boolean> {
  return (await db.document.count({ where: { id: documentId, discardedAt: { not: null } } })) > 0;
}

// ---------------------------------------------------------------------------
// 登録した後の取り消し
// ---------------------------------------------------------------------------

export interface RecordedEvidence {
  documentId: string;
  /** 手入力の仕訳, or a 明細待ち that is still waiting. */
  kind: "entry" | "wait";
  /** The entry or the expense wait. */
  id: string;
  date: CalendarDate;
  description: string;
  amount: Money;
  /** The date of the reversing entry (11 §5); `null` for a 明細待ち. */
  reversalDate: CalendarDate | null;
}

export type RecordedEvidenceCheck =
  | { target: RecordedEvidence; blockedReason: null }
  /** `blockedReason`: what to undo first; `null` when nothing is recorded with this evidence. */
  | { target: null; blockedReason: string | null };

const blocked = (blockedReason: string | null): RecordedEvidenceCheck => ({
  target: null,
  blockedReason,
});

const VOID_SEPARATELY = "取引を取り消してから、証憑を無効にしてください";

/**
 * Whether 「取引と証憑を取り消す」 applies (13 §4.2): one manual entry or one waiting expense and
 * one document, paired only with each other. The screens and `cancelRecordedEvidence` both ask
 * here; the checks of the void itself stay where they are (`getJournalEntryDetail`).
 */
export async function checkRecordedEvidence(
  db: Db,
  documentId: string,
): Promise<RecordedEvidenceCheck> {
  const document = await db.document.findUnique({
    where: { id: documentId },
    select: {
      status: true,
      payableEntry: { select: { status: true } },
      links: {
        select: {
          walletTransactionId: true,
          invoiceId: true,
          journalEntry: { select: { id: true, status: true } },
        },
      },
      expenseWaits: { where: { status: "waiting" } },
      _count: {
        select: {
          importBatches: true,
          expenseDrafts: true,
          expenseClaims: { where: { status: { not: "void" } } },
          paymentRequests: { where: { status: { in: ACTIVE_PAYMENT_REQUESTS } } },
          serviceContracts: true,
          contractNotices: true,
        },
      },
    },
  });
  if (!document || document.status === "voided") return blocked(null);
  const entries = document.links.flatMap(({ journalEntry }) =>
    journalEntry?.status === "posted" ? [journalEntry.id] : [],
  );
  const waits = document.expenseWaits;
  if (entries.length + waits.length === 0) return blocked(null);
  const used = document._count;
  if (document.payableEntry?.status === "posted")
    return blocked("支払予定に登録しています。先に支払の画面で登録を取り消してください");
  if (used.paymentRequests) return blocked("支払依頼に使用中です。先に依頼を取り消してください");
  if (used.expenseClaims || used.expenseDrafts)
    return blocked("立替の申請に使っています。先に申請を取り消してください");
  if (used.importBatches || document.links.some((link) => link.walletTransactionId))
    return blocked("口座の明細に紐づいています。先に明細との紐づけを外してください");
  if (document.links.some((link) => link.invoiceId))
    return blocked("請求書に紐づいています。先に請求書との紐づけを外してください");
  if (used.serviceContracts || used.contractNotices)
    return blocked(`契約の証憑に使っています。${VOID_SEPARATELY}`);
  if (entries.length + waits.length > 1)
    return blocked(
      "複数の取引に使っています。取引をそれぞれ取り消してから、証憑を無効にしてください",
    );

  const [wait] = waits;
  if (wait) {
    return {
      target: {
        documentId,
        kind: "wait",
        id: wait.id,
        date: fromDbDate(wait.spentOn),
        description: wait.description,
        amount: wait.amount,
        reversalDate: null,
      },
      blockedReason: null,
    };
  }

  const entryId = entries[0]!;
  const [entry, others, lines, receipt] = await Promise.all([
    getJournalEntryDetail(db, entryId),
    db.documentLink.count({
      where: {
        journalEntryId: entryId,
        documentId: { not: documentId },
        document: { status: { not: "voided" } },
      },
    }),
    db.walletTransaction.count({ where: { cancelledAt: null, journalEntryId: entryId } }),
    db.receipt.findFirst({
      where: { journalEntryId: entryId, voidedAt: null },
      select: { number: true },
    }),
  ]);
  if (!entry) return blocked(null);
  if (entry.blockedReason) return blocked(entry.blockedReason);
  if (receipt) return blocked(`先に領収書 ${receipt.number} を無効にしてください`);
  if (lines) return blocked(`口座の明細と照合した取引です。${VOID_SEPARATELY}`);
  if (entry.sourceKind !== "manual")
    return blocked(
      `${SOURCE_KIND_LABELS[entry.sourceKind]}から登録した取引です。${VOID_SEPARATELY}`,
    );
  if (others) return blocked(`この取引には証憑が複数あります。${VOID_SEPARATELY}`);
  return {
    target: {
      documentId,
      kind: "entry",
      id: entry.id,
      date: entry.entryDate,
      description: entry.description,
      amount: entry.debitTotal,
      reversalDate: entry.reversalDate,
    },
    blockedReason: null,
  };
}

/** `checkRecordedEvidence` from the entry's side: its only evidence. */
export async function checkEntryEvidence(db: Db, entryId: string): Promise<RecordedEvidenceCheck> {
  const links = await db.documentLink.findMany({
    where: { journalEntryId: entryId, document: { status: { not: "voided" } } },
    select: { documentId: true },
    take: 2,
  });
  const [only] = links;
  if (!only) return blocked(null);
  const check = await checkRecordedEvidence(db, only.documentId);
  return check.target && check.target.id !== entryId ? blocked(null) : check;
}

/**
 * 取引と証憑を取り消す (13 §4.2), in one transaction: the void of the entry (its reversing entry is
 * dated like 取消, 11 §5) or of the 明細待ち, then the void of the evidence. `targetId` is the entry or
 * the wait the person saw; anything else recorded since then refuses the cancel.
 */
export async function cancelRecordedEvidence(
  db: Db,
  input: { documentId: string; targetId: string; reason: string },
  options: WriteOptions,
): Promise<RecordedEvidence> {
  return runInTransaction(db, async (tx) => {
    // The order the other writes take them in: payment requests, the wait, the document, the entry.
    await lockSettings(tx, "paymentRequests");
    await tx.$queryRaw`SELECT "id" FROM "expense_wait" WHERE "id" = ${input.targetId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "document" WHERE "id" = ${input.documentId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "journal_entry" WHERE "id" = ${input.targetId} FOR UPDATE`;
    const { target, blockedReason } = await checkRecordedEvidence(tx, input.documentId);
    if (!target || target.id !== input.targetId) {
      throw new SettingsError(
        blockedReason ?? "取引か証憑の状態が変わりました。画面を読み込み直してください",
      );
    }
    if (target.kind === "entry") {
      await voidJournalEntryWithOpenDate(tx, target.id, { reason: input.reason }, options);
    } else {
      await cancelExpenseWait(tx, target.id, input.reason, options);
    }
    await voidDocument(tx, { id: target.documentId, reason: input.reason }, options);
    return target;
  });
}
