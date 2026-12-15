"use server";

import {
  acceptProfileChange,
  changeEmployeeProfileFields,
  getPrismaClient,
  readProfileChange,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { actor } from "@/lib/actor";
import { attempt, parseId } from "@/lib/action-result";
import { authorizeAction } from "@/lib/authz";

export async function changeProfileAction(employeeId: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    await changeEmployeeProfileFields(
      getPrismaClient(),
      parseId(employeeId),
      Object.fromEntries(form),
      await actor(),
    );
    revalidatePath("/payroll/employees");
  });
}

export async function readProfileChangeAction(id: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => readProfileChange(getPrismaClient(), parseId(id), await actor()));
}

export async function acceptProfileChangeAction(id: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    await acceptProfileChange(getPrismaClient(), parseId(id), await actor());
    revalidatePath("/", "layout");
  });
}
