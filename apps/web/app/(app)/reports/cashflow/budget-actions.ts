"use server";

import { requireBooks } from "@/lib/books-guard";
import { freezeBudget, getPrismaClient, previewBudget } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { toActionError } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function previewBudgetAction(
  yearNo: number,
): Promise<ActionResult<Awaited<ReturnType<typeof previewBudget>>>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  try {
    return { ok: true, data: await previewBudget(getPrismaClient(), yearNo) };
  } catch (error) {
    return toActionError(error);
  }
}

export async function freezeBudgetAction(yearNo: number, signature: string): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  try {
    await freezeBudget(getPrismaClient(), yearNo, signature, { actor: await actor() });
    revalidatePath("/reports/cashflow");
    revalidatePath("/books");
    return { ok: true, data: null };
  } catch (error) {
    return toActionError(error);
  }
}
