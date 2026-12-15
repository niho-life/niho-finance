"use server";

import { getPrismaClient, saveEmployeeAbsence } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function saveAbsenceAction(employeeId: string, id: string | null, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    await saveEmployeeAbsence(
      getPrismaClient(),
      parseId(employeeId),
      id ? parseId(id) : null,
      formValues(form),
      await actor(),
    );
    revalidatePath("/", "layout");
    return null;
  });
}
