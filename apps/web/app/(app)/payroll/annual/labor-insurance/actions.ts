"use server";
import {
  getPrismaClient,
  saveLaborRenewal,
  previewLaborPayment,
  postLaborPayment,
  type LaborPaymentInput,
} from "@niho-finance/db";
import type { LaborChoices } from "@niho-finance/payroll";
import { revalidatePath } from "next/cache";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { attemptPayroll } from "../../_lib/errors";
import { toEntryView } from "../../_lib/views";

export async function saveRenewalAction(year: number, token: string, choices: LaborChoices) {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attemptPayroll(async () => {
    const version = await saveLaborRenewal(getPrismaClient(), year, token, choices, await actor());
    revalidatePath("/payroll/annual", "layout");
    return version;
  });
}
export async function previewRenewalAction(input: LaborPaymentInput) {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attemptPayroll(async () => {
    const result = await previewLaborPayment(getPrismaClient(), input);
    return { ...result, preview: result.preview ? toEntryView(result.preview) : null };
  });
}
export async function registerRenewalAction(input: LaborPaymentInput, token: string) {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attemptPayroll(async () => {
    const no = await postLaborPayment(getPrismaClient(), input, token, await actor());
    revalidatePath("/payroll/annual", "layout");
    return no;
  });
}
