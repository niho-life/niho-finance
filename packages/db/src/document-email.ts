import { appendAuditLog, type Db } from "./audit";
import { copyRecordedEvidenceLinks } from "./evidence-correspondence";
import { SettingsError } from "./errors";
import { parseDocumentExtraction } from "./reading";
import { runInTransaction } from "./transaction";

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
      !(file.mime === "application/pdf" || file.mime.startsWith("image/"))
    ) {
      throw new SettingsError("メールの原本には有効な PDF または画像を追加してください");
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
  return { email, sources: sources.map(({ email: source }) => source.document) };
}
