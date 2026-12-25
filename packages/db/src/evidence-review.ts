import {
  isValidInvoiceRegistrationNumber,
  normalizeInvoiceRegistrationNumber,
} from "@niho-finance/ledger";
import { hasLegalEntityForm, normalizeIssuerName, type Reading } from "@niho-finance/reader";
import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import type { EvidenceDisposition, Prisma } from "./prisma";
import { runInTransaction } from "./transaction";

export const EVIDENCE_DISPOSITION_LABELS: Record<EvidenceDisposition, string> = {
  outgoing: "自社が発行した書類",
  settlement: "入金・売上の明細",
  other_recipient: "宛名が会社ではありません",
  non_transaction: "取引の対象外",
  reminder: "届いていない請求の督促",
  number_conflict: "同じ書類番号の内容を確認",
};

type ExpenseEvidence = {
  evidenceDisposition: EvidenceDisposition | null;
  expenseDecision: boolean | null;
  relatedEvidenceId: string | null;
};

type CompanyIdentity = { name: string; invoiceRegistrationNumber: string | null };

export function evidenceRegistrationNumber(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = normalizeInvoiceRegistrationNumber(value.normalize("NFKC"));
  return isValidInvoiceRegistrationNumber(normalized) ? normalized : null;
}

function nameKey(name: string | null | undefined): string {
  return normalizeIssuerName((name ?? "").normalize("NFKC").replace(/\s*(?:御中|様)\s*$/u, ""));
}

export function classifyEvidence(
  reading: Reading,
  company: CompanyIdentity | null,
): EvidenceDisposition | null {
  if (reading.role === "incoming_statement") return "settlement";
  if (reading.role === "non_transaction") return "non_transaction";
  const ownName = nameKey(company?.name);
  const ownNumber = evidenceRegistrationNumber(company?.invoiceRegistrationNumber);
  const isCompany = (name: string | null | undefined, number: string | null | undefined) =>
    (ownName !== "" && nameKey(name) === ownName) ||
    (ownNumber !== null && evidenceRegistrationNumber(number) === ownNumber);

  if (isCompany(reading.issuerName, reading.registrationNumber)) return "outgoing";
  if (reading.role === "reminder") return "reminder";
  if (!company || isCompany(reading.recipientName, reading.recipientRegistrationNumber))
    return null;

  const recipient = nameKey(reading.recipientName);
  if (!recipient || recipient === "上") return null;
  return hasLegalEntityForm(reading.recipientName ?? "") ||
    evidenceRegistrationNumber(reading.recipientRegistrationNumber)
    ? "other_recipient"
    : null;
}

export function expenseEvidenceProblem(document: ExpenseEvidence): string | null {
  if (document.relatedEvidenceId) return "同じ取引の代表の証憑から記録してください";
  if (document.expenseDecision === false) return "対象外にした証憑です";
  if (
    document.expenseDecision === true &&
    (document.evidenceDisposition === "other_recipient" ||
      document.evidenceDisposition === "non_transaction")
  )
    return null;
  return document.evidenceDisposition
    ? EVIDENCE_DISPOSITION_LABELS[document.evidenceDisposition]
    : null;
}

/**
 * Until the attachments of a mail read as one message are classified, only its primary one can be
 * recorded.
 */
export const UNCLASSIFIED_ATTACHMENT_WHERE = {
  primary: false,
  email: {
    readAsMessage: true,
    classifiedAt: null,
    document: { status: { not: "voided" } },
  },
} satisfies Prisma.DocumentEmailAttachmentWhereInput;

/** Attachments classified as other or uncertain require an explicit review before posting. */
export async function emailAttachmentProblem(db: Db, documentId: string): Promise<string | null> {
  const row = await db.documentEmailAttachment.findFirst({
    where: {
      documentId,
      disposition: { in: ["other", "review"] },
      email: { document: { status: { not: "voided" } } },
    },
    select: { disposition: true },
  });
  return row ? "メールの添付を証憑として確認してから記録してください" : null;
}

/** These documents remain in the books and the search, but need no expense work. */
export const ACTION_EVIDENCE_CLASSIFICATION_WHERE: Prisma.DocumentWhereInput = {
  relatedEvidenceId: null,
  OR: [
    { expenseDecision: true },
    {
      expenseDecision: null,
      OR: [
        { evidenceDisposition: null },
        { evidenceDisposition: { in: ["other_recipient", "reminder", "number_conflict"] } },
      ],
    },
  ],
};

export const EXPENSE_EVIDENCE_CLASSIFICATION_WHERE: Prisma.DocumentWhereInput = {
  relatedEvidenceId: null,
  OR: [
    { expenseDecision: true, evidenceDisposition: { in: ["other_recipient", "non_transaction"] } },
    { expenseDecision: null, evidenceDisposition: null },
  ],
};

export async function setExpenseEvidenceDecision(
  db: Db,
  documentId: string,
  input: { decision: boolean | null; reason: string },
  actor: string,
) {
  const reason = input.reason.trim();
  if (!reason || reason.length > 200)
    throw new SettingsError("理由を200文字以内で入力してください");
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "document" WHERE "id" = ${documentId} FOR UPDATE`;
    const document = await tx.document.findUnique({ where: { id: documentId } });
    if (!document || document.status === "voided")
      throw new SettingsError("有効な証憑を選んでください");
    if (
      input.decision === true &&
      document.evidenceDisposition !== "other_recipient" &&
      document.evidenceDisposition !== "non_transaction"
    ) {
      throw new SettingsError("この証憑は経費の確認対象に変更できません");
    }
    if (document.expenseDecision === input.decision) return;
    await tx.document.update({
      where: { id: documentId },
      data: { expenseDecision: input.decision },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "document",
      entityId: documentId,
      action: "document.expense_review",
      before: { decision: document.expenseDecision },
      after: { decision: input.decision },
      reason,
    });
  });
}
