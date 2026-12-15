"use server";

import {
  getPrismaClient,
  saveRecordsPolicy,
  saveDocumentRetentionYear,
  SettingsError,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, formInput } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { POLICY_VERSION } from "@/lib/documents/policy";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

/**
 * 設定 › 証憑の規程 (13 §5): puts the policy text of `POLICY_VERSION` in force with its 施行日 and
 * the people responsible. Recorded as `records_policy.save` by the repository.
 */
export async function saveRecordsPolicyAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const result = await attempt(async () =>
    saveRecordsPolicy(
      getPrismaClient(),
      { ...formInput(formData), version: POLICY_VERSION },
      { actor: await actor() },
    ),
  );
  if (!result.ok) return result;
  // The settings index shows the 施行日.
  revalidatePath("/", "layout");
  return { ok: true, data: null };
}

export async function saveRetentionYearAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const id = formData.get("fiscalYearId");
  if (typeof id !== "string" || !id)
    return attempt(() => {
      throw new SettingsError("事業年度を選んでください");
    });
  const result = await attempt(async () =>
    saveDocumentRetentionYear(
      getPrismaClient(),
      id,
      { filingDueDate: formData.get("filingDueDate"), taxLoss: formData.get("taxLoss") },
      await actor(),
    ),
  );
  if (!result.ok) return result;
  revalidatePath("/settings/documents-policy");
  return { ok: true, data: null };
}
