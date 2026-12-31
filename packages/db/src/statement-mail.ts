import { sha256Hex } from "@niho-finance/importers";
import type { Db } from "./audit";
import { attachImportBatchDocument } from "./documents";
import { lockCsvImport, type ImportOptions } from "./imports";
import { MAX_CSV_FILE_BYTES } from "./schemas";
import { inspectStatementFile, intakeStatementFile } from "./statement-intake";
import { runInTransaction } from "./transaction";

/**
 * The mailed statements still to import (12-imports §1.7): fewer live imports than the file has
 * accounts with lines, so that one account taken from the screen does not hide the other.
 */
export async function listPendingStatementMail(db: Db, documentId?: string): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT d.id FROM document d
    WHERE d.statement_sections > (
        SELECT count(*) FROM import_batch b WHERE b.document_id = d.id AND b.cancelled_at IS NULL
      )
      AND d.status <> 'voided' AND d.discarded_at IS NULL
      AND EXISTS (
        SELECT 1 FROM document_email_attachment a
        WHERE a.document_id = d.id AND a.disposition <> 'other'
      )
      AND (${documentId ?? null}::text IS NULL OR d.id = ${documentId ?? null})
    ORDER BY d.id`;
  return rows.map(({ id }) => id);
}

function address(sender: string | null) {
  const text = sender?.trim() ?? "";
  const value = /<([^<>]+)>$/.exec(text)?.[1]?.trim() ?? text;
  return /^[^<>\s@]+@[^<>\s@]+$/.test(value) ? value.toLowerCase() : null;
}

/**
 * Whether a person has imported a statement of this address into each wallet, from the screen that
 * shows the address. The job's own imports (`job`) prove nothing: a file forwarded by hand goes in
 * unseen. Nor does a file that another address had sent as well, as the screen shows only one.
 */
async function approved(db: Db, sender: string | null, walletIds: string[], job: string) {
  const from = address(sender);
  if (!from) return false;
  const history = await db.importBatch.findMany({
    where: {
      walletId: { in: walletIds },
      cancelledAt: null,
      executedBy: { not: job },
      document: {
        statementSections: { not: null },
        emailAttachments: { some: { email: { sender: { contains: from, mode: "insensitive" } } } },
      },
    },
    select: {
      walletId: true,
      executedAt: true,
      document: {
        select: {
          emailAttachments: {
            select: {
              email: { select: { sender: true, document: { select: { uploadedAt: true } } } },
            },
          },
        },
      },
    },
  });
  const allowed = new Set(
    history
      .filter(({ document, executedAt }) => {
        // A later resend can point to the same attachment. It cannot grant a new sender access.
        const seen = (document?.emailAttachments ?? []).filter(
          ({ email }) => email.document.uploadedAt <= executedAt,
        );
        return seen.length > 0 && seen.every(({ email }) => address(email.sender) === from);
      })
      .map(({ walletId }) => walletId),
  );
  return walletIds.every((id) => allowed.has(id));
}

// A preceding section can change the balance or format used to inspect the next one.
class ReviewRequired extends Error {}

/**
 * Imports every account of a mailed statement, or none (12-imports §1.7). `options.actor` is the
 * job: what it imports never approves a sender.
 */
export async function importMailedStatement(
  db: Db,
  input: { documentId: string; fileName: string; bytes: Uint8Array; emailId?: string },
  options: ImportOptions & { afterImport: NonNullable<ImportOptions["afterImport"]> },
): Promise<{ imported: number; pending: boolean }> {
  const pending = { imported: 0, pending: true };
  try {
    return await runInTransaction(db, async (tx) => {
      await lockCsvImport(tx);
      await tx.$queryRaw`SELECT id FROM document WHERE id = ${input.documentId} FOR UPDATE`;
      if (!(await listPendingStatementMail(tx, input.documentId)).length)
        return { imported: 0, pending: false };
      const document = await tx.document.findUniqueOrThrow({
        where: { id: input.documentId },
        select: {
          sha256: true,
          emailAttachments: {
            where: { emailId: input.emailId },
            select: { email: { select: { channel: true, sender: true } } },
          },
        },
      });
      const [attachment] = document.emailAttachments;
      if (
        !attachment ||
        document.emailAttachments.length !== 1 ||
        input.bytes.byteLength > MAX_CSV_FILE_BYTES ||
        sha256Hex(input.bytes) !== document.sha256
      )
        return pending;
      const { sender, channel } = attachment.email;
      const sections = (await inspectStatementFile(tx, input)).filter(({ empty }) => !empty);
      const ready = sections.filter(({ status }) => status === "ready");
      if (sections.some(({ status }) => status !== "ready" && status !== "duplicate"))
        return pending;
      const walletIds = ready.map(({ wallet }) => wallet!.id);
      if (
        ready.length > 0 &&
        channel !== "manual" &&
        (channel !== "automatic" || !(await approved(tx, sender, walletIds, options.actor)))
      )
        return pending;
      const attach = (batchId: string) =>
        attachImportBatchDocument(tx, { batchId, documentId: input.documentId }, options);
      // The same file may have been imported before the mail came, without a document.
      const bare = await tx.importBatch.findMany({
        where: {
          id: { in: sections.flatMap(({ imported }) => imported?.batchId ?? []) },
          documentId: null,
        },
        select: { id: true },
      });
      for (const { id } of bare) await attach(id);
      ready.sort((a, b) => (a.period?.from ?? "").localeCompare(b.period?.from ?? ""));
      for (const { section, wallet } of ready) {
        const { outcome } = await intakeStatementFile(tx, { ...input, section }, options);
        if (!outcome?.batchId || outcome.walletId !== wallet?.id) throw new ReviewRequired();
        await attach(outcome.batchId);
      }
      const left = await listPendingStatementMail(tx, input.documentId);
      return { imported: ready.length, pending: left.length > 0 };
    });
  } catch (error) {
    if (error instanceof ReviewRequired && "$transaction" in db) return pending;
    throw error;
  }
}
