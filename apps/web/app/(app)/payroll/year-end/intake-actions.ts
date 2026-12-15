"use server";

import {
  finishYearEndReview,
  getPrismaClient,
  requestYearEndSubmissions,
  saveYearEndSettlementSetting,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { attemptPayroll } from "../_lib/errors";

export async function requestYearEndAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(async () => {
    const count = await requestYearEndSubmissions(getPrismaClient(), values, {
      actor: await actor(),
    });
    revalidatePath("/payroll/year-end", "layout");
    return count;
  });
}

export async function reviewYearEndAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(async () => {
    await finishYearEndReview(getPrismaClient(), values, { actor: await actor() });
    revalidatePath("/payroll/year-end", "layout");
    return null;
  });
}

export async function saveSettlementSettingAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(async () => {
    await saveYearEndSettlementSetting(getPrismaClient(), values, { actor: await actor() });
    revalidatePath("/payroll/year-end", "layout");
    return null;
  });
}
