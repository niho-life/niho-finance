import { isAcceptedDocumentMime } from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { copyRecordedEvidenceLinks } from "./evidence-correspondence";
import { SettingsError } from "./errors";
import { parseDocumentExtraction } from "./reading";
import { runInTransaction } from "./transaction";

export type EmailAttachmentDispositionChange = "evidence" | "other";

export interface EmailAttachmentChangePreview {
  emailId: string;
  documentId: string;
  originalName: string | null;
  disposition: string;
  voided: boolean;
  blockedReason: string | null;
}

function uniqueIds(ids: readonly string[]) {
  return [...new Set(ids)].sort();
}

export async function previewEmailAttachmentDispositionChange(
  db: Db,
  documentIds: readonly string[],
  emailId?: string,
): Promise<EmailAttachmentChangePreview[]> {
  const ids = uniqueIds(documentIds);
  if (!ids.length || ids.length > 50) throw new SettingsError("変更する添付を選んでください");
  const rows = await db.documentEmailAttachment.findMany({
    where: { documentId: { in: ids }, ...(emailId ? { emailId } : {}) },
    orderBy: [{ emailId: "asc" }, { documentId: "asc" }],
    select: {
      emailId: true,
      documentId: true,
      disposition: true,
      document: {
        select: {
          originalName: true,
          status: true,
          payableEntryId: true,
          relatedEvidenceId: true,
          _count: {
            select: {
              links: true,
              evidenceFollowUps: true,
              importBatches: true,
              expenseClaims: true,
            },
          },
        },
      },
    },
  });
  if (rows.length !== ids.length) throw new SettingsError("メール由来の添付が見つかりません");
  return rows.map((row) => {
    const linked =
      row.document.status === "linked" ||
      row.document.payableEntryId !== null ||
      row.document.relatedEvidenceId !== null ||
      row.document._count.links > 0 ||
      row.document._count.evidenceFollowUps > 0 ||
      row.document._count.importBatches > 0 ||
      row.document._count.expenseClaims > 0;
    return {
      emailId: row.emailId,
      documentId: row.documentId,
      originalName: row.document.originalName,
      disposition: row.disposition,
      voided: row.document.status === "voided",
      blockedReason: linked
        ? "仕訳・明細・同じ取引などに紐づいているため、メールの添付には戻せません"
        : row.document.status === "voided"
          ? "無効にした証憑の扱いは変更できません"
          : null,
    };
  });
}

/** Reversible evidence/other classification. Bulk writes require the exact previewed id list. */
export async function setEmailAttachmentDisposition(
  db: Db,
  input: {
    documentIds: readonly string[];
    disposition: EmailAttachmentDispositionChange;
    reason: string;
    emailId?: string;
    confirmedDocumentIds?: readonly string[];
  },
  actor: string,
) {
  const ids = uniqueIds(input.documentIds);
  const reason = input.reason.trim();
  if (!reason || reason.length > 200)
    throw new SettingsError("理由を 200 字以内で入力してください");
  if (ids.length > 1) {
    const confirmed = uniqueIds(input.confirmedDocumentIds ?? []);
    if (confirmed.join("\n") !== ids.join("\n")) {
      throw new SettingsError("変更する添付の一覧を確認してから実行してください");
    }
  }
  return runInTransaction(db, async (tx) => {
    for (const id of ids) {
      await tx.$queryRaw`SELECT "id" FROM "document" WHERE "id" = ${id} FOR UPDATE`;
    }
    const preview = await previewEmailAttachmentDispositionChange(tx, ids, input.emailId);
    if (preview.some(({ voided }) => voided))
      throw new SettingsError("無効にした証憑の扱いは変更できません");
    if (input.disposition === "other") {
      const blocked = preview.find(({ blockedReason }) => blockedReason);
      if (blocked) throw new SettingsError(blocked.blockedReason!);
    }
    for (const row of preview) {
      if (row.disposition === input.disposition) continue;
      await tx.documentEmailAttachment.update({
        where: {
          emailId_documentId: { emailId: row.emailId, documentId: row.documentId },
        },
        data: { disposition: input.disposition, reviewedByUser: true },
      });
      const change = { disposition: input.disposition, emailId: row.emailId };
      await appendAuditLog(tx, {
        actor,
        action: "document.email_attachment_review",
        entity: "document",
        entityId: row.documentId,
        before: { disposition: row.disposition, emailId: row.emailId },
        after: change,
        reason,
      });
      await appendAuditLog(tx, {
        actor,
        action: "document.email_attachment_review",
        entity: "document",
        entityId: row.emailId,
        before: { documentId: row.documentId, disposition: row.disposition },
        after: { documentId: row.documentId, disposition: input.disposition },
        reason,
      });
    }
    return preview;
  });
}

export async function attachEmailDocument(
  db: Db,
  emailId: string,
  documentId: string,
  actor: string,
) {
  return runInTransaction(db, async (tx) => {
    const candidate = await tx.document.findUnique({
      where: { id: emailId },
      select: { relatedEvidenceId: true },
    });
    const root = candidate?.relatedEvidenceId;
    if (root) await tx.$queryRaw`SELECT "id" FROM "document" WHERE "id" = ${root} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "document" WHERE "id" = ${emailId} FOR UPDATE`;
    const mail = await tx.documentEmail.findUnique({
      where: { documentId: emailId },
      select: { document: { select: { status: true, relatedEvidenceId: true } } },
    });
    if (mail && mail.document.relatedEvidenceId !== (root ?? null)) {
      throw new SettingsError("関連する証憑が変わりました。画面を読み込み直して追加してください");
    }
    const file = await tx.document.findUnique({
      where: { id: documentId },
      select: { status: true, mime: true },
    });
    if (
      !mail ||
      mail.document.status === "voided" ||
      !file ||
      file.status === "voided" ||
      !isAcceptedDocumentMime(file.mime)
    ) {
      throw new SettingsError("メールの原本には有効な添付ファイルを追加してください");
    }
    const added = await tx.documentEmailAttachment.createMany({
      data: { emailId, documentId },
      skipDuplicates: true,
    });
    if (added.count) {
      await appendAuditLog(tx, {
        actor,
        action: "document.email_attachment",
        entity: "document",
        entityId: emailId,
        after: { documentId },
      });
      await copyRecordedEvidenceLinks(
        tx,
        mail.document.relatedEvidenceId ?? emailId,
        documentId,
        actor,
      );
    }
  });
}

/** Keep the original mail while making each of its attachments available for manual recording. */
export async function separateEmailAttachments(db: Db, id: string, actor: string) {
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "document" WHERE "id" = ${id} FOR UPDATE`;
    const mail = await tx.documentEmail.findUnique({
      where: { documentId: id },
      select: {
        readAsMessage: true,
        needsOriginal: true,
        attachments: {
          where: { document: { status: { not: "voided" } } },
          select: { documentId: true },
          take: 1,
        },
        document: {
          select: {
            status: true,
            relatedEvidenceId: true,
            payableEntryId: true,
            readLeaseUntil: true,
            extraction: true,
            _count: { select: { links: true, evidenceFollowUps: true } },
          },
        },
      },
    });
    if (!mail || mail.document.status !== "inbox" || !mail.attachments.length) {
      throw new SettingsError("未登録のメールと有効な添付を選んでください");
    }
    if (!mail.readAsMessage) return;
    const { document } = mail;
    if (
      document.relatedEvidenceId ||
      document.payableEntryId ||
      document._count.links ||
      document._count.evidenceFollowUps ||
      (document.readLeaseUntil && document.readLeaseUntil.getTime() > Date.now()) ||
      parseDocumentExtraction(document.extraction)?.status === "proposed"
    ) {
      throw new SettingsError(
        "メールの読み取りや紐づけの状態が変わりました。画面を読み込み直してください",
      );
    }
    await tx.documentEmail.update({
      where: { documentId: id },
      data: { readAsMessage: false, needsOriginal: false, originalDueDate: null },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "document",
      entityId: id,
      action: "document.email_attachments_separated",
      before: { readAsMessage: true, needsOriginal: mail.needsOriginal },
      after: { readAsMessage: false, needsOriginal: false },
      reason: "添付ごとに記録",
    });
  });
}

export async function documentEmailDetails(db: Db, documentId: string) {
  const [email, sources] = await Promise.all([
    db.documentEmail.findUnique({
      where: { documentId },
      include: {
        attachments: {
          include: { document: { select: { id: true, originalName: true, status: true } } },
        },
      },
    }),
    db.documentEmailAttachment.findMany({
      where: { documentId },
      include: {
        email: { select: { document: { select: { id: true, originalName: true, status: true } } } },
      },
    }),
  ]);
  return {
    email,
    sources: sources.map((source) => ({
      ...source.email.document,
      disposition: source.disposition,
      type: source.type,
      confidence: source.confidence,
      reason: source.reason,
      transactionGroup: source.transactionGroup,
      primary: source.primary,
      paid: source.paid,
    })),
  };
}

/** The newest mail taken in: shows whether forwarding works without opening the inbox. */
export async function lastEvidenceMail(db: Db) {
  const mail = await db.documentEmail.findFirst({
    orderBy: { document: { uploadedAt: "desc" } },
    select: { senderDomain: true, document: { select: { uploadedAt: true } } },
  });
  return mail && { receivedAt: mail.document.uploadedAt, senderDomain: mail.senderDomain };
}
