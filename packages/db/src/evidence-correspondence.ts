import { addDays, type DocumentLinkKind } from "@niho-finance/ledger";
import { fromStoredReading, normalizeIssuerName, type Reading } from "@niho-finance/reader";
import { appendAuditLog, type Db } from "./audit";
import { ACTIVE_SPLIT_CHILD, DOCUMENT_EVIDENCE_SCOPE } from "./document-split-scope";
import { fromDbDateOrNull, toDbDate } from "./dates";
import { linkDocument } from "./documents";
import { SettingsError } from "./errors";
import { evidenceRegistrationNumber } from "./evidence-review";
import type { EvidenceDisposition, Prisma } from "./prisma";
import { runInTransaction, type Tx } from "./transaction";

export function normalizeEvidenceNumber(value: string | null | undefined): string | null {
  const normalized = value
    ?.normalize("NFKC")
    .trim()
    .replace(/^(?:(?:no\.\s*|no(?=\s|\d)\s*|#\s*|番号\s*)+)/iu, "")
    .replace(/\s/gu, "")
    .toUpperCase();
  return normalized || null;
}

export function evidenceIssuerKey(reading: Reading, domain: string | null): string | null {
  const registration = evidenceRegistrationNumber(
    reading.numberIssuerName || reading.numberIssuerRegistrationNumber
      ? reading.numberIssuerRegistrationNumber
      : reading.registrationNumber,
  );
  if (registration) return `registration:${registration}`;
  const name = normalizeIssuerName(reading.numberIssuerName ?? reading.issuerName ?? "");
  return name ? `name:${name}` : domain ? `domain:${domain}` : null;
}

export async function lockEvidenceIssuer(tx: Tx, key: string) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`evidence-issuer:${key}`}))::text AS "locked"`;
}

type SearchEvidence = {
  id: string;
  evidenceIssuerKey: string | null;
  evidenceNumber: string | null;
  evidenceReference: string | null;
  evidenceDisposition?: EvidenceDisposition | null;
  txnDate: Date | null;
  amount: bigint | null;
};

function otherEvidence(document: SearchEvidence, rootOnly = true): Prisma.DocumentWhereInput {
  return {
    id: { not: document.id },
    evidenceIssuerKey: document.evidenceIssuerKey,
    status: { not: "voided" },
    ...DOCUMENT_EVIDENCE_SCOPE,
    ...(rootOnly ? { relatedEvidenceId: null } : {}),
  };
}

function numberCondition(document: SearchEvidence): Prisma.DocumentWhereInput[] {
  const conditions: Prisma.DocumentWhereInput[] = [];
  if (document.evidenceNumber) {
    conditions.push(
      { evidenceNumber: document.evidenceNumber },
      { evidenceReference: document.evidenceNumber },
    );
  }
  if (document.evidenceReference) conditions.push({ evidenceNumber: document.evidenceReference });
  return conditions;
}

function evidenceReading(extraction: Prisma.JsonValue) {
  const rawReading =
    extraction && typeof extraction === "object" && !Array.isArray(extraction)
      ? extraction.reading
      : undefined;
  return fromStoredReading(rawReading);
}

const candidateSelect = {
  id: true,
  amount: true,
  txnDate: true,
  originalName: true,
  evidenceDisposition: true,
  status: true,
  expenseDecision: true,
  kind: true,
  payableEntryId: true,
} satisfies Prisma.DocumentSelect;

const numberCandidateSelect = {
  ...candidateSelect,
  extraction: true,
  splitChildren: { where: ACTIVE_SPLIT_CHILD, select: { id: true }, take: 1 },
};

const possibleRoots: Prisma.DocumentWhereInput = {
  OR: [{ evidenceDisposition: null }, { evidenceDisposition: "reminder" }],
};

export async function findSameEvidence(tx: Db, document: SearchEvidence) {
  const conditions = numberCondition(document);
  if (!document.evidenceIssuerKey || !conditions.length) return [];
  const candidates = await tx.document.findMany({
    where: {
      ...otherEvidence(document, false),
      AND: [
        { OR: [{ expenseDecision: null }, { expenseDecision: true }] },
        possibleRoots,
        { OR: conditions },
      ],
    },
    orderBy: [{ uploadedAt: "asc" }, { id: "asc" }],
    take: 100,
    select: { ...numberCandidateSelect, relatedEvidence: { select: numberCandidateSelect } },
  });
  const roots = new Map<
    string,
    (typeof candidates)[number] | NonNullable<(typeof candidates)[number]["relatedEvidence"]>
  >();
  for (const hit of candidates) {
    const root = hit.relatedEvidence ?? hit;
    if (
      root.id !== document.id &&
      root.status !== "voided" &&
      root.splitChildren.length === 0 &&
      root.expenseDecision !== false &&
      (root.evidenceDisposition === null || root.evidenceDisposition === "reminder")
    )
      roots.set(root.id, root);
  }
  return [...roots.values()].map(({ extraction, splitChildren: _splitChildren, ...row }) => {
    const reading = evidenceReading(extraction);
    return {
      ...row,
      amount: row.amount ?? (reading?.currency === "JPY" ? reading.totalAmount : null),
    };
  });
}

export async function copyRecordedEvidenceLinks(tx: Tx, from: string, to: string, actor: string) {
  const links = await tx.documentLink.findMany({
    where: {
      documentId: from,
      OR: [
        { journalEntry: { status: "posted" } },
        { walletTransaction: { cancelledAt: null, status: { in: ["registered", "transfer"] } } },
        { invoice: { status: { notIn: ["void", "draft"] } } },
      ],
    },
    select: { journalEntryId: true, walletTransactionId: true, invoiceId: true },
  });
  for (const link of links) {
    if (link.journalEntryId) {
      await linkDocument(
        tx,
        { kind: "journal_entry", id: link.journalEntryId, documentId: to },
        { actor },
      );
    } else if (link.walletTransactionId) {
      await linkDocument(
        tx,
        { kind: "wallet_transaction", id: link.walletTransactionId, documentId: to },
        { actor },
      );
    } else if (link.invoiceId) {
      await linkDocument(tx, { kind: "invoice", id: link.invoiceId, documentId: to }, { actor });
    }
  }
}

export async function relateEvidence(
  tx: Tx,
  rootId: string,
  relatedId: string,
  actor: string,
  paidByReceipt = false,
) {
  if (rootId === relatedId) return;
  await tx.$queryRaw`SELECT "id" FROM "document" WHERE "id" IN (${rootId}, ${relatedId}) ORDER BY "id" FOR UPDATE`;
  if (
    await tx.cardReceipt.count({
      where: { documentId: { in: [rootId, relatedId] }, status: "submitted" },
    })
  )
    throw new SettingsError("会社のカードの領収書は結合できません");
  const root = await tx.document.findUnique({
    where: { id: rootId },
    select: {
      status: true,
      relatedEvidenceId: true,
      splitChildren: { where: ACTIVE_SPLIT_CHILD, select: { id: true }, take: 1 },
    },
  });
  if (!root || root.status === "voided" || root.relatedEvidenceId || root.splitChildren.length) {
    throw new SettingsError("紐づける証憑が変わりました。画面を読み込み直してください");
  }
  const result = await tx.document.updateMany({
    where: { id: relatedId, status: { not: "voided" }, relatedEvidenceId: null },
    data: { relatedEvidenceId: rootId },
  });
  if (result.count === 0) return;
  await appendAuditLog(tx, {
    actor,
    entity: "document",
    entityId: relatedId,
    action: "document.related_evidence",
    after: { documentId: rootId },
  });
  if (paidByReceipt) {
    const changed = await tx.document.updateMany({
      where: { id: rootId, status: "inbox", kind: "invoice_in", payableEntryId: null },
      data: { kind: "receipt" },
    });
    if (changed.count) {
      await appendAuditLog(tx, {
        actor,
        entity: "document",
        entityId: rootId,
        action: "document.update",
        before: { kind: "invoice_in" },
        after: { kind: "receipt" },
        reason: "同じ取引の領収書を確認",
      });
    }
  }
  await copyRecordedEvidenceLinks(tx, rootId, relatedId, actor);
  const attachments = await tx.documentEmailAttachment.findMany({
    where: { emailId: relatedId, document: { status: { not: "voided" } } },
    select: { documentId: true },
  });
  for (const attachment of attachments) {
    await copyRecordedEvidenceLinks(tx, rootId, attachment.documentId, actor);
  }
}

async function relatedCandidates(db: Db, document: SearchEvidence) {
  if (document.evidenceDisposition === "number_conflict") {
    return (await findSameEvidence(db, document)).filter(
      (row) => row.evidenceDisposition !== "reminder",
    );
  }
  const date = fromDbDateOrNull(document.txnDate);
  if (!document.evidenceIssuerKey || document.amount === null || !date) return [];
  return db.document.findMany({
    where: {
      ...otherEvidence(document),
      amount: document.amount,
      txnDate: { gte: toDbDate(addDays(date, -14)), lte: toDbDate(addDays(date, 14)) },
      AND: [
        { OR: [{ expenseDecision: null }, { expenseDecision: true }] },
        { evidenceDisposition: null },
      ],
    },
    select: candidateSelect,
    orderBy: [{ txnDate: "desc" }, { id: "asc" }],
    take: 5,
  });
}

export async function loadEvidenceCorrespondence(db: Db, id: string) {
  const row = await db.document.findUnique({
    where: { id },
    include: {
      relatedEvidence: { select: candidateSelect },
      evidenceFollowUps: {
        where: { status: { not: "voided" } },
        select: candidateSelect,
        orderBy: { uploadedAt: "asc" },
      },
    },
  });
  if (!row) return null;
  const showCandidates =
    !row.relatedEvidence &&
    (!row.evidenceNumber ||
      !row.evidenceReference ||
      row.evidenceDisposition === "number_conflict") &&
    (row.evidenceDisposition === null ||
      row.evidenceDisposition === "reminder" ||
      row.evidenceDisposition === "number_conflict");
  const reading = evidenceReading(row.extraction);
  return {
    recipientName: reading?.recipientName ?? null,
    evidenceDisposition: row.evidenceDisposition,
    expenseDecision: row.expenseDecision,
    relatedEvidenceId: row.relatedEvidenceId,
    parent: row.relatedEvidence,
    followUps: row.evidenceFollowUps,
    candidates: showCandidates ? await relatedCandidates(db, row) : [],
  };
}

export async function confirmEvidenceCorrespondence(
  db: Db,
  id: string,
  rootId: string,
  actor: string,
) {
  return runInTransaction(db, async (tx) => {
    const initial = await tx.document.findUnique({ where: { id } });
    if (!initial?.evidenceIssuerKey) throw new SettingsError("照合する証憑が見つかりません");
    await lockEvidenceIssuer(tx, initial.evidenceIssuerKey);
    const row = await tx.document.findUniqueOrThrow({ where: { id } });
    if (row.relatedEvidenceId === rootId) return;
    if (row.relatedEvidenceId || row.status !== "inbox") {
      throw new SettingsError("証憑の候補が変わりました。画面を読み込み直して確認してください");
    }
    const root = (await relatedCandidates(tx, row)).find((candidate) => candidate.id === rootId);
    if (!root) {
      throw new SettingsError("証憑の候補が変わりました。画面を読み込み直して確認してください");
    }
    const reading = evidenceReading(row.extraction);
    const amount = row.amount ?? (reading?.currency === "JPY" ? reading.totalAmount : null);
    const paidByReceipt =
      row.evidenceDisposition !== "reminder" &&
      (row.kind === "receipt" || reading?.documentType === "receipt") &&
      amount !== null &&
      amount > 0n &&
      root.amount === amount;
    await relateEvidence(tx, rootId, id, actor, paidByReceipt);
  });
}

export const waitForOriginalWhere = {
  document: {
    status: { not: "voided" },
    OR: [{ expenseDecision: null }, { expenseDecision: true }],
  },
  needsOriginal: true,
  attachments: {
    none: { disposition: { not: "other" }, document: { status: { not: "voided" } } },
  },
} satisfies Prisma.DocumentEmailWhereInput;

/** Link the read email, its valid attachments and its known follow-ups when recording a transaction. */
export async function linkEvidenceGroup(
  tx: Tx,
  input: { documentId: string; kind: DocumentLinkKind; id: string },
  options: Parameters<typeof linkDocument>[2],
) {
  const root = await linkDocument(tx, input, options);
  const records = await tx.document.findMany({
    where: {
      status: { not: "voided" },
      OR: [{ id: input.documentId }, { relatedEvidenceId: input.documentId }],
    },
    select: {
      id: true,
      emailReception: {
        select: {
          bodyTransactionGroup: true,
          attachments: {
            where: {
              disposition: { not: "other" },
              document: { status: { not: "voided" } },
            },
            select: { documentId: true, transactionGroup: true },
          },
        },
      },
    },
  });
  const ids = new Set(
    records.flatMap((record) => [
      record.id,
      ...(record.emailReception?.attachments
        .filter(
          (file) =>
            !record.emailReception?.bodyTransactionGroup ||
            file.transactionGroup === record.emailReception.bodyTransactionGroup,
        )
        .map((file) => file.documentId) ?? []),
    ]),
  );
  ids.delete(input.documentId);
  for (const documentId of ids) await linkDocument(tx, { ...input, documentId }, options);
  return root;
}
