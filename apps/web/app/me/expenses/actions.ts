"use server";

import {
  discardStagedDocument,
  requireExpenseUpload,
  requireExpenseUser,
  submitCardReceipt,
  withdrawCardReceipt,
  runInTransaction,
  getPrismaClient,
  requirePreapprovalHandoff,
  saveExpenseReport,
  SettingsError,
  transitionExpenseReport,
} from "@niho-finance/db";
import { SELF_SERVICE_FILE_MAX_BYTES } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { saveBytesAsDocument } from "@niho-finance/storage/save";

import { automaticReadingEnabled, scheduleAutomaticReading } from "@/lib/reader/automatic";
import { deleteDiscardedPhoto } from "@/lib/documents/staging";

const receiptLines = z.array(z.record(z.string(), z.unknown())).max(30);

export async function saveExpenseReportAction(form: FormData) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const prisma = getPrismaClient();
    const preapprovalId = form.get("preapprovalId")
      ? parseId(form.get("preapprovalId"))
      : undefined;
    if (preapprovalId)
      await requirePreapprovalHandoff(prisma, preapprovalId, user, user.id, "reimbursement");
    const serializedLines = z.string().parse(form.get("lines"));
    const lines = receiptLines.parse(JSON.parse(serializedLines));
    const id = await saveExpenseReport(
      prisma,
      {
        id: form.get("id") || undefined,
        claimantId: form.get("claimantId") || undefined,
        preapprovalId,
        title: form.get("title"),
        comment: form.get("comment") || undefined,
        lines,
      },
      user,
    );
    revalidatePath("/me/expenses");
    return id;
  });
}

export async function uploadExpenseReceiptAction(form: FormData) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const input = form.get("file");
    if (!(input instanceof File) || input.size === 0 || input.size > SELF_SERVICE_FILE_MAX_BYTES) {
      throw new SettingsError("10 MB 以下の写真か PDF を選んでください");
    }
    const prisma = getPrismaClient();
    await requireExpenseUpload(prisma, user);
    const saved = await saveBytesAsDocument(
      prisma,
      {
        bytes: new Uint8Array(await input.arrayBuffer()),
        mime: input.type,
        originalName: input.name,
        source: "upload",
        kind: "receipt",
      },
      { actor: user.email, expenseUploaderId: user.id },
    );
    let own = true;
    if (saved.duplicate) {
      const existing = await prisma.document.findFirst({
        where: {
          id: saved.documentId,
          ...(user.role === "employee"
            ? {
                uploadedBy: user.email,
                OR: [{ expenseUploaderId: user.id }, { expenseUploaderId: null }],
              }
            : {}),
        },
        select: { expenseUploaderId: true },
      });
      if (!existing) throw new SettingsError("この証憑は申請に使えません");
      own = existing.expenseUploaderId === user.id;
    }
    const reading = automaticReadingEnabled() && own;
    if (reading && !saved.duplicate)
      await scheduleAutomaticReading(saved.documentId, saved.document.mime);
    return { id: saved.documentId, reading };
  });
}

export async function submitCardReceiptAction(line: unknown) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const id = await submitCardReceipt(getPrismaClient(), line, await selfServiceIdentity());
    revalidatePath("/", "layout");
    return id;
  });
}

export async function withdrawCardReceiptAction(id: string) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    await withdrawCardReceipt(getPrismaClient(), parseId(id), await selfServiceIdentity());
    revalidatePath("/", "layout");
  });
}

export async function discardExpenseReceiptAction(id: string) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    await runInTransaction(getPrismaClient(), async (tx) => {
      await requireExpenseUser(tx, user);
      const row = await tx.document.findFirst({
        where: {
          id: parseId(id),
          expenseUploaderId: user.id,
          uploadedBy: user.email,
          staging: "staged",
        },
        select: { id: true },
      });
      if (!row) throw new SettingsError("取り消せる写真を選んでください");
      await discardStagedDocument(tx, row.id, { actor: user.email });
    });
    await deleteDiscardedPhoto(id);
    revalidatePath("/me/expenses");
  });
}

export async function expenseReportAction(
  id: string,
  command: string,
  reason: string,
  revision?: number,
) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const result = await transitionExpenseReport(
      getPrismaClient(),
      parseId(id),
      command,
      reason,
      user,
      revision,
    );
    revalidatePath("/", "layout");
    return { revision: result.revision, status: result.status };
  });
}
