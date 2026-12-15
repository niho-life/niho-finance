"use server";

import {
  getPrismaClient,
  importOnboardingRequest,
  requestEmployeeOnboarding,
  returnOnboardingRequest,
  revealEmployeePersonalData,
  toggleOnboardingCheck,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { attemptPayroll } from "../../_lib/errors";

export async function requestOnboardingAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const by = await actor();
  const result = await attemptPayroll(() =>
    requestEmployeeOnboarding(getPrismaClient(), values, { actor: by }),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function importOnboardingAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const by = await actor();
  const result = await attemptPayroll(() =>
    importOnboardingRequest(getPrismaClient(), values, { actor: by }),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function returnOnboardingAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const by = await actor();
  const result = await attemptPayroll(() =>
    returnOnboardingRequest(getPrismaClient(), values, { actor: by }),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function toggleEmployeeChecklistAction(id: string, key: string, done: boolean) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const by = await actor();
  const result = await attemptPayroll(() =>
    toggleOnboardingCheck(getPrismaClient(), id, key, done, { actor: by }),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function revealEmployeeDataAction(employeeId: string, type: "address" | "bank") {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  if (type !== "address" && type !== "bank") return { ok: false as const };
  const by = await actor();
  const result = await attemptPayroll(() =>
    revealEmployeePersonalData(getPrismaClient(), employeeId, type, { actor: by }),
  );
  return result.ok ? { ok: true as const, value: result.data } : { ok: false as const };
}
