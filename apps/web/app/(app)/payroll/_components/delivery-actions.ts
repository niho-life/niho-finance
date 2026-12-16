"use server";

import {
  getPrismaClient,
  publishPayrollDelivery,
  recordPayrollHandoff,
  remindUnreadPayrollDeliveries,
  revokePayrollDelivery,
  undoPayrollHandoff,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { attemptPayroll } from "../_lib/errors";

export async function publishDeliveryAction(input: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(async () => {
    await publishPayrollDelivery(getPrismaClient(), input, { actor: await actor() });
    revalidatePath("/payroll", "layout");
    revalidatePath("/me/payslips", "layout");
    return null;
  });
}

export async function revokeDeliveryAction(input: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(async () => {
    await revokePayrollDelivery(getPrismaClient(), input, { actor: await actor() });
    revalidatePath("/payroll", "layout");
    revalidatePath("/me/payslips", "layout");
    return null;
  });
}

export async function recordHandoffAction(input: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(async () => {
    await recordPayrollHandoff(getPrismaClient(), input, { actor: await actor() });
    revalidatePath("/payroll", "layout");
    return null;
  });
}

export async function undoHandoffAction(id: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(async () => {
    await undoPayrollHandoff(getPrismaClient(), id, { actor: await actor() });
    revalidatePath("/payroll", "layout");
    return null;
  });
}

export async function remindDeliveryAction(input: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(async () => {
    await remindUnreadPayrollDeliveries(getPrismaClient(), input, { actor: await actor() });
    return null;
  });
}
