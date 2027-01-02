"use server";

import {
  getPrismaClient,
  saveWorkflowRequest,
  transitionWorkflowRequest,
  reassignWorkflowStep,
  getWorkflowForm,
  previewWorkflowRoute,
  workflowAmount,
  SettingsError,
} from "@niho-finance/db";
import { sniffDocumentMime } from "@niho-finance/storage/mime";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import type { ActionResult } from "@/lib/action-types";
import type { WorkflowStatus } from "@niho-finance/db";

export async function saveRequestAction(
  id: string | null,
  revision: number | undefined,
  submit: boolean,
  form: FormData,
): Promise<ActionResult<{ id: string; status: WorkflowStatus }>> {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const db = getPrismaClient();
    const files = form
      .getAll("attachments")
      .filter((file): file is File => file instanceof File && file.size > 0);
    const invalid = (message: string) => new SettingsError(message, { field: "attachments" });
    if (files.length > 5) throw invalid("添付は5件までです");
    if (files.some((file) => file.size > 3000000)) throw invalid("添付は1件3 MBまでです");
    if (files.reduce((sum, file) => sum + file.size, 0) > 10000000)
      throw invalid("添付は合計10 MBまでです");
    const add = await Promise.all(
      files.map(async (file) => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const mime = sniffDocumentMime(bytes);
        if (mime !== "application/pdf" && mime !== "image/png" && mime !== "image/jpeg")
          throw invalid("PDF、PNG または JPEG を添付してください");
        return { bytes, mime, name: file.name };
      }),
    );
    const fields = formValues(form);
    const values = Object.fromEntries(
      Object.entries(fields)
        .filter(([key]) => key.startsWith("field:"))
        .map(([key, value]) => [key.slice(6), value]),
    );
    const input = {
      formId: parseId(form.get("formId")),
      title: fields.title ?? "",
      values,
    };
    const result = await db.$transaction(async (tx) => {
      const saved = await saveWorkflowRequest(tx, id === null ? null : parseId(id), input, user, {
        expectedRevision: revision,
        add,
        removeAttachmentIds: form.getAll("removeAttachment").map(parseId),
      });
      const status = submit
        ? await transitionWorkflowRequest(tx, saved.id, "submit", "", user, saved.revision)
        : "draft";
      return { id: saved.id, status };
    });
    revalidatePath("/", "layout");
    return result;
  });
}

export async function changeRequestAction(
  id: string,
  revision: number,
  command: string,
  reason: string,
): Promise<ActionResult<WorkflowStatus>> {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const db = getPrismaClient();
    const status = await transitionWorkflowRequest(
      db,
      parseId(id),
      z.enum(["submit", "withdraw", "approve", "return", "reject", "cancel"]).parse(command),
      reason,
      user,
      revision,
    );
    revalidatePath("/", "layout");
    return status;
  });
}

export async function reassignRequestAction(
  id: string,
  revision: number,
  approverId: string,
  reason: string,
): Promise<ActionResult<void>> {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const db = getPrismaClient();
    await reassignWorkflowStep(db, parseId(id), parseId(approverId), reason, user, revision);
    revalidatePath("/", "layout");
  });
}

export async function previewRouteAction(
  formId: string,
  amount: string,
): Promise<ActionResult<Awaited<ReturnType<typeof previewWorkflowRoute>>>> {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const db = getPrismaClient();
    const form = await getWorkflowForm(db, parseId(formId));
    if (!form) throw new SettingsError("様式が見つかりません");
    const value = workflowAmount(amount.trim());
    if (amount.trim() && value === null) return { error: "円の整数を入力してください" };
    return previewWorkflowRoute(db, form, value, user.id);
  });
}
