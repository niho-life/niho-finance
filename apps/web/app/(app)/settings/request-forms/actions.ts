"use server";

import {
  getPrismaClient,
  saveWorkflowForm,
  setWorkflowFormActive,
  reorderWorkflowForms,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, parseBoolean, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import type { ActionResult } from "@/lib/action-types";
import type { WorkflowFormInput } from "@niho-finance/db";

export async function saveFormAction(
  id: string | null,
  revision: number | undefined,
  input: WorkflowFormInput,
): Promise<ActionResult<{ id: string; revision: number }>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const db = getPrismaClient();
    const actor = user.email;

    const result = await saveWorkflowForm(db, id === null ? null : parseId(id), input, {
      actor,
      expectedRevision: revision,
    });
    revalidatePath("/", "layout");
    return result;
  });
}

export async function setFormActiveAction(
  id: string,
  revision: number,
  isActive: boolean,
): Promise<ActionResult<void>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const db = getPrismaClient();
    const actor = user.email;

    await setWorkflowFormActive(db, parseId(id), parseBoolean(isActive), {
      actor,
      expectedRevision: revision,
    });
    revalidatePath("/", "layout");
  });
}

export async function reorderFormsAction(ids: string[]): Promise<ActionResult<void>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const db = getPrismaClient();
    const actor = user.email;

    await reorderWorkflowForms(db, ids.map(parseId), { actor });
    revalidatePath("/", "layout");
  });
}
