"use server";

import { isScope } from "@niho-finance/api";
import {
  createIntegration,
  getPrismaClient,
  issueIntegrationKey,
  revokeIntegrationKey,
  setIntegrationActive,
  SettingsError,
  updateIntegration,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, parseBoolean, parseId } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

const PATH = "/settings/integrations";

/** 名前 and 権限 of the form. Only what the API has now can be chosen. */
function fields(form: FormData) {
  const scopes = form.getAll("scopes").map(String);
  if (!scopes.every(isScope)) {
    throw new SettingsError("権限を選び直してください", { field: "scopes" });
  }
  const name = form.get("name");
  return { name: typeof name === "string" ? name : "", scopes };
}

export async function createIntegrationAction(form: FormData): Promise<ActionResult<string>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    const id = await createIntegration(getPrismaClient(), fields(form), { actor: await actor() });
    revalidatePath(PATH);
    return id;
  });
}

export async function updateIntegrationAction(
  id: string,
  form: FormData,
): Promise<ActionResult<null>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    const input = { id: parseId(id), ...fields(form) };
    await updateIntegration(getPrismaClient(), input, { actor: await actor() });
    revalidatePath(PATH, "layout");
    return null;
  });
}

export async function setIntegrationActiveAction(
  id: string,
  isActive: boolean,
): Promise<ActionResult<null>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    const input = { id: parseId(id), isActive: parseBoolean(isActive) };
    await setIntegrationActive(getPrismaClient(), input, { actor: await actor() });
    revalidatePath(PATH, "layout");
    return null;
  });
}

/** Answers with the whole key: nothing can show it again. */
export async function issueIntegrationKeyAction(id: string): Promise<ActionResult<string>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    const key = await issueIntegrationKey(getPrismaClient(), parseId(id), { actor: await actor() });
    revalidatePath(PATH, "layout");
    return key;
  });
}

export async function revokeIntegrationKeyAction(
  id: string,
  keyId: string,
): Promise<ActionResult<null>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    const input = { integrationId: parseId(id), keyId: parseId(keyId) };
    await revokeIntegrationKey(getPrismaClient(), input, { actor: await actor() });
    revalidatePath(PATH, "layout");
    return null;
  });
}
