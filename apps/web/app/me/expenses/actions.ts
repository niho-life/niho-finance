"use server";

import {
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
import { saveBytesAsDocument } from "@/lib/storage/save";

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
    const saved = await saveBytesAsDocument(
      prisma,
      {
        bytes: new Uint8Array(await input.arrayBuffer()),
        mime: input.type,
        originalName: input.name,
        source: "upload",
        kind: "receipt",
      },
      { actor: user.email },
    );
    if (user.role === "employee") {
      const own = await prisma.document.findFirst({
        where: { id: saved.documentId, uploadedBy: user.email },
        select: { id: true },
      });
      if (!own) throw new SettingsError("この証憑は申請に使えません");
    }
    return saved.documentId;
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
