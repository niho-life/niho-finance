"use server";

import {
  attachPaymentRequestInvoice,
  getPrismaClient,
  requirePreapprovalHandoff,
  savePaymentRequest,
  transitionPaymentRequest,
  SettingsError,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { readDocumentForActor } from "@/lib/reader/read-document";
import { saveBytesAsDocument } from "@niho-finance/storage/save";

export async function uploadPaymentRequestInvoiceAction(form: FormData) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const file = form.get("invoice");
    if (!(file instanceof File) || !file.size) throw new SettingsError("請求書を添えてください");
    if (file.size > 10 * 1024 * 1024) throw new SettingsError("請求書のファイルは 10 MB までです");
    const db = getPrismaClient();
    const preapprovalId = form.get("preapprovalId")
      ? parseId(form.get("preapprovalId"))
      : undefined;
    if (preapprovalId) await requirePreapprovalHandoff(db, preapprovalId, user, user.id, "invoice");
    const saved = await saveBytesAsDocument(
      db,
      {
        bytes: new Uint8Array(await file.arrayBuffer()),
        mime: file.type,
        originalName: file.name,
        source: "upload",
        kind: "invoice_in",
      },
      { actor: user.email },
    );
    const id = await attachPaymentRequestInvoice(db, saved.documentId, user, preapprovalId);
    const current = await db.document.findUniqueOrThrow({
      where: { id: saved.documentId },
      select: { extraction: true },
    });
    const reading = current.extraction
      ? null
      : await attempt(() => readDocumentForActor(saved.documentId, user.email));
    revalidatePath("/", "layout");
    return { id, manual: reading !== null && (!reading.ok || reading.data.status === "failed") };
  });
}

export async function savePaymentRequestAction(id: string, submit: boolean, form: FormData) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const { partnerId, invoiceNumber, invoiceDate, dueDate, amount, description } =
      formValues(form);
    await savePaymentRequest(
      getPrismaClient(),
      parseId(id),
      {
        partnerId,
        invoiceNumber,
        invoiceDate,
        dueDate,
        amount,
        description,
        partnerName: form.get("partnerName"),
        isIndividual: form.get("isIndividual")
          ? form.get("isIndividual") === "individual"
          : undefined,
      },
      await selfServiceIdentity(),
      submit === true,
    );
    revalidatePath("/", "layout");
    return null;
  });
}

export async function decidePaymentRequestAction(
  id: string,
  command: string,
  reason: string,
  choice?: { partnerId?: string; isIndividual?: boolean },
) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    await transitionPaymentRequest(
      getPrismaClient(),
      parseId(id),
      command,
      reason,
      await selfServiceIdentity(),
      choice,
    );
    revalidatePath("/", "layout");
    return null;
  });
}
