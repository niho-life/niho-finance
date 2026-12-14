import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import { runInTransaction } from "./transaction";

export async function attachEmailDocument(
  db: Db,
  emailId: string,
  documentId: string,
  actor: string,
) {
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "document" WHERE "id" = ${emailId} FOR UPDATE`;
    const mail = await tx.documentEmail.findUnique({
      where: { documentId: emailId },
      select: { document: { select: { status: true } } },
    });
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
    }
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
