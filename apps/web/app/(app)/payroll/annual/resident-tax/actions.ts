"use server";

import {
  getPrismaClient,
  importResidentTaxNotices,
  saveResidentTaxDesignation,
  saveResidentTaxNotice,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { attemptPayroll } from "../../_lib/errors";

export async function saveNoticeAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(async () => {
    await saveResidentTaxNotice(getPrismaClient(), values, { actor: await actor() });
    revalidatePath("/payroll", "layout");
    return null;
  });
}

export async function saveDesignationAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attemptPayroll(async () => {
    await saveResidentTaxDesignation(getPrismaClient(), values, { actor: await actor() });
    revalidatePath("/payroll", "layout");
    return null;
  });
}

export async function importNoticesAction(year: number, data: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const file = data.get("file");
  if (!(file instanceof File) || file.size === 0 || file.size > 200_000) {
    return {
      ok: false as const,
      error: "200 KB 以下の通知書 CSV を選んでください",
      fieldErrors: {},
    };
  }
  return attemptPayroll(async () => {
    const count = await importResidentTaxNotices(
      getPrismaClient(),
      year,
      new Uint8Array(await file.arrayBuffer()),
      { actor: await actor() },
    );
    revalidatePath("/payroll", "layout");
    return count;
  });
}
