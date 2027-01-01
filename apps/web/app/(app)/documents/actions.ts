"use server";

import { requireBooks } from "@/lib/books-guard";
import {
  attachEmailDocument,
  cancelRecordedEvidence,
  confirmEvidenceCorrespondence,
  discardStagedDocument,
  separateEmailAttachments,
  setExpenseEvidenceDecision,
  setEmailAttachmentDisposition,
  getPrismaClient,
  linkDocument,
  postStatementWithDocument,
  unlinkDocument,
  updateDocument,
  voidDocument,
  type DocumentDetail,
} from "@niho-finance/db";
import { formatYenInput, type DocumentLinkKind } from "@niho-finance/ledger";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { attempt, inlinePatch, parseId } from "@/lib/action-result";
import type { ActionResult, RowValues } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { deleteDiscardedPhoto } from "@/lib/documents/staging";
import { timestampConfig } from "@/lib/timestamp/config";
import { recheckTimestamp, requestTimestampAgain } from "@/lib/timestamp/manage";

/*
 * Server Actions of /documents (13-documents §4): the items, 無効にする, 紐づける / 外す. The
 * repository validates every input with its Zod schemas and writes the audit log as
 * `NIHO_FINANCE_ACTOR`. Registering and replacing files go through the API (`complete`).
 */

const prisma = () => getPrismaClient();
const by = async () => ({ actor: await actor() });

async function write<T, R>(
  run: () => Promise<T>,
  toData: (value: T) => R,
): Promise<ActionResult<R>> {
  const result = await attempt(run);
  if (!result.ok) return result;
  // The list's counts, the detail's candidates, the entries' documents and the shell all read it.
  revalidatePath("/", "layout");
  return { ok: true, data: toData(result.data) };
}

const nothing = () => null;

const cancelSchema = z.object({
  documentId: z.string().min(1).max(64),
  targetId: z.string().min(1).max(64),
  reason: z
    .string()
    .trim()
    .min(1, "理由を入力してください")
    .max(200, "理由は 200 字までにしてください"),
});

/** The items the detail edits in place. */
const DOCUMENT_FIELDS = [
  "kind",
  "txnDate",
  "amount",
  "partnerId",
  "partnerName",
  "invoiceRegistrationNumber",
  "evidenceNumber",
  "evidenceReference",
  "evidenceIssuerName",
  "note",
] as const;

/** The saved items as the cells show them (amount with 3-digit grouping, empty as ""). */
function documentValues(document: DocumentDetail): RowValues {
  return {
    kind: document.kind,
    txnDate: document.txnDate ?? "",
    amount: formatYenInput(document.amount),
    partnerId: document.partnerId ?? "",
    partnerName: document.partnerName ?? "",
    invoiceRegistrationNumber: document.invoiceRegistrationNumber ?? "",
    evidenceNumber: document.evidenceNumber ?? "",
    evidenceReference: document.evidenceReference ?? "",
    evidenceIssuerName: document.evidenceIssuerName ?? "",
    note: document.note ?? "",
  };
}

export async function updateDocumentAction(
  id: string,
  patch: RowValues,
): Promise<ActionResult<RowValues>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => updateDocument(prisma(), inlinePatch(id, patch, DOCUMENT_FIELDS), await by()),
    documentValues,
  );
}

export async function voidDocumentAction(id: string, reason: string): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => voidDocument(prisma(), { id: parseId(id), reason }, await by()),
    nothing,
  );
}

/**
 * 取り消す (13 §4.2): a photo nothing uses yet goes away with what was read from it. The page of the
 * document is gone then, so the caller moves on and refreshes; nothing is revalidated here.
 */
export async function discardDocumentAction(id: string): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    const documentId = parseId(id);
    await discardStagedDocument(prisma(), documentId, await by());
    await deleteDiscardedPhoto(documentId);
  });
  return result.ok ? { ok: true, data: null } : result;
}

/** 取引と証憑を取り消す (13 §4.2): `targetId` is the entry or the 明細待ち the person saw. */
export async function cancelRecordedEvidenceAction(values: {
  documentId: string;
  targetId: string;
  reason: string;
}): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => cancelRecordedEvidence(prisma(), cancelSchema.parse(values), await by()),
    nothing,
  );
}

/** タイムスタンプ (13 §4.3): 「もう一度依頼する」. */
export async function requestTimestampAgainAction(id: string): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      requestTimestampAgain(prisma(), parseId(id), timestampConfig(), { actor: await actor() }),
    nothing,
  );
}

/** タイムスタンプ (13 §4.3): 「もう一度確認する」. */
export async function recheckTimestampAction(id: string): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => recheckTimestamp(prisma(), parseId(id), { actor: await actor() }),
    nothing,
  );
}

export interface DocumentLinkValues {
  kind: DocumentLinkKind;
  /** The entry / statement line / invoice. */
  id: string;
  documentId: string;
}

export async function linkDocumentAction(values: DocumentLinkValues): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  if (values.kind !== "invoice") await requireBooks();
  return write(async () => linkDocument(prisma(), values, await by()), nothing);
}

export async function unlinkDocumentAction(values: DocumentLinkValues): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  if (values.kind !== "invoice") await requireBooks();
  return write(async () => unlinkDocument(prisma(), values, await by()), nothing);
}

export async function postEvidenceStatementAction(values: unknown): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(async () => postStatementWithDocument(prisma(), values, await by()), nothing);
}

export async function attachEmailDocumentAction(
  emailId: string,
  documentId: string,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => attachEmailDocument(prisma(), parseId(emailId), parseId(documentId), await actor()),
    nothing,
  );
}

export async function separateEmailAttachmentsAction(id: string): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(async () => separateEmailAttachments(prisma(), parseId(id), await actor()), nothing);
}

export async function setEmailAttachmentDispositionAction(
  documentIds: string[],
  disposition: "evidence" | "other",
  reason: string,
  emailId?: string,
  confirmedDocumentIds?: string[],
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      setEmailAttachmentDisposition(
        prisma(),
        {
          documentIds: documentIds.map(parseId),
          disposition,
          reason,
          ...(emailId ? { emailId: parseId(emailId) } : {}),
          ...(confirmedDocumentIds
            ? { confirmedDocumentIds: confirmedDocumentIds.map(parseId) }
            : {}),
        },
        await actor(),
      ),
    nothing,
  );
}

export async function setExpenseEvidenceDecisionAction(
  id: string,
  values: unknown,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(async () => {
    const input = z
      .object({ decision: z.boolean().nullable(), reason: z.string().max(200) })
      .parse(values);
    await setExpenseEvidenceDecision(prisma(), parseId(id), input, await actor());
  }, nothing);
}

export async function confirmEvidenceCorrespondenceAction(
  id: string,
  parentId: string,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      confirmEvidenceCorrespondence(prisma(), parseId(id), parseId(parentId), await actor()),
    nothing,
  );
}
