"use server";

import { getPrismaClient, postRetirement, previewRetirement } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function previewRetirementAction(employeeId: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(() => previewRetirement(getPrismaClient(), parseId(employeeId), formValues(form)));
}

export async function postRetirementAction(employeeId: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const row = await postRetirement(
      getPrismaClient(),
      parseId(employeeId),
      formValues(form),
      await actor(),
    );
    revalidatePath("/", "layout");
    return row;
  });
}
