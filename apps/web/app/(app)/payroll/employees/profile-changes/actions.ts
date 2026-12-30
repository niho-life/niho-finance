"use server";

import {
  acceptProfileChange,
  changeEmployeeProfileFields,
  getPrismaClient,
  readProfileChange,
  returnProfileChange,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { actor } from "@/lib/actor";
import { attempt, parseId } from "@/lib/action-result";
import { authorizeAction } from "@/lib/authz";
import { findProfileBanks } from "@/app/me/profile/bank-search";

export async function changeProfileAction(employeeId: string, form: FormData) {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attempt(async () => {
    await changeEmployeeProfileFields(
      getPrismaClient(),
      parseId(employeeId),
      Object.fromEntries(form),
      await actor(),
    );
    revalidatePath("/payroll/employees");
    revalidatePath(`/payroll/employees/${employeeId}`);
  });
}

export async function readProfileChangeAction(id: string) {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attempt(async () => readProfileChange(getPrismaClient(), parseId(id), await actor()));
}

export async function acceptProfileChangeAction(id: string) {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attempt(async () => {
    await acceptProfileChange(getPrismaClient(), parseId(id), await actor());
    revalidatePath("/", "layout");
  });
}

export async function returnProfileChangeAction(id: string, reason: string) {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attempt(async () => {
    await returnProfileChange(getPrismaClient(), parseId(id), reason, await actor());
    revalidatePath("/payroll/employees/profile-changes");
    revalidatePath("/payroll/action-center");
    revalidatePath("/me/profile");
    revalidatePath("/", "layout");
  });
}

export async function searchEmployeeBankAction(query: string, bankCode?: string) {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attempt(() => Promise.resolve(findProfileBanks(query, bankCode)));
}
