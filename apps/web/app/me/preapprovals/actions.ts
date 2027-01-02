"use server";

import {
  getPrismaClient,
  PREAPPROVAL_ATTACHMENT_LIMIT,
  savePreapprovalRequest,
  SettingsError,
  transitionPreapproval,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { sniffDocumentMime } from "@niho-finance/storage/mime";

async function attachedFile(form: FormData) {
  const file = form.get("attachment");
  if (!(file instanceof File) || !file.size) return undefined;
  if (file.size > PREAPPROVAL_ATTACHMENT_LIMIT) {
    throw new SettingsError("添付は 3 MB までです");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffDocumentMime(bytes);
  if (mime !== "application/pdf" && mime !== "image/png" && mime !== "image/jpeg") {
    throw new SettingsError("PDF、PNG または JPEG を添付してください");
  }
  return { bytes, mime, name: file.name };
}

export async function savePreapprovalAction(
  id: string | null,
  revision: number | undefined,
  submit: boolean,
  form: FormData,
) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const attachment = await attachedFile(form);
    const result = await getPrismaClient().$transaction(async (tx) => {
      const saved = await savePreapprovalRequest(
        tx,
        id === null ? null : parseId(id),
        formValues(form),
        user,
        attachment,
        revision,
      );
      const status = submit
        ? await transitionPreapproval(tx, saved.id, "submit", "", user, saved.revision)
        : null;
      return { id: saved.id, status };
    });
    revalidatePath("/", "layout");
    return result;
  });
}

export async function changePreapprovalAction(
  id: string,
  revision: number,
  command: string,
  reason: string,
) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const status = await transitionPreapproval(
      getPrismaClient(),
      parseId(id),
      command,
      reason,
      await selfServiceIdentity(),
      revision,
    );
    revalidatePath("/", "layout");
    return status;
  });
}
