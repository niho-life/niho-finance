"use server";

import {
  getPrismaClient,
  requirePreapprovalHandoff,
  saveExpenseReport,
  SettingsError,
  transitionExpenseReport,
} from "@niho-finance/db";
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
    for (const [i, line] of lines.entries()) {
      const input = form.get(`receipt-${i}`);
      if (!(input instanceof File) || input.size === 0) continue;
      if (input.size > 10 * 1024 * 1024) throw new SettingsError("証憑は 10 MB までです");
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
      const own = await prisma.document.findFirst({
        where: { id: saved.documentId, uploadedBy: user.email },
        select: { id: true },
      });
      if (!own && user.role === "employee") throw new SettingsError("この証憑は申請に使えません");
      line.documentId = saved.documentId;
    }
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
