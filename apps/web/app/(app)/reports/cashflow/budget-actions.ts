"use server";

import { freezeBudget, getPrismaClient, previewBudget } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { toActionError } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { authorize } from "@/lib/authz";

export async function previewBudgetAction(
  yearNo: number,
): Promise<ActionResult<Awaited<ReturnType<typeof previewBudget>>>> {
  try {
    await authorize("accountant", { registerFirstOwner: false });
    return { ok: true, data: await previewBudget(getPrismaClient(), yearNo) };
  } catch (error) {
    return toActionError(error);
  }
}

export async function freezeBudgetAction(yearNo: number, signature: string): Promise<ActionResult> {
  try {
    const actor = await authorize("accountant");
    await freezeBudget(getPrismaClient(), yearNo, signature, { actor });
    revalidatePath("/reports/cashflow");
    revalidatePath("/books");
    return { ok: true, data: null };
  } catch (error) {
    return toActionError(error);
  }
}
