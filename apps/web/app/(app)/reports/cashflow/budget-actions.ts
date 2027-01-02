"use server";

import { requireBooks } from "@/lib/books-guard";
import { freezeBudget, getPrismaClient, previewBudget } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { toActionError } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { loadCompanyFeatures } from "@/lib/data";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function previewBudgetAction(
  yearNo: number,
  prospects: boolean,
): Promise<ActionResult<Awaited<ReturnType<typeof previewBudget>>>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  if (typeof prospects !== "boolean")
    return { ok: false, fieldErrors: {}, error: "商談中の案件を入れるか選んでください" };
  try {
    return {
      ok: true,
      data: await previewBudget(getPrismaClient(), yearNo, {
        prospects: prospects && (await loadCompanyFeatures()).customers,
      }),
    };
  } catch (error) {
    return toActionError(error);
  }
}

export async function freezeBudgetAction(
  yearNo: number,
  signature: string,
  prospects: boolean,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  if (typeof prospects !== "boolean")
    return { ok: false, fieldErrors: {}, error: "商談中の案件を入れるか選んでください" };
  try {
    await freezeBudget(getPrismaClient(), yearNo, signature, {
      actor: await actor(),
      prospects: prospects && (await loadCompanyFeatures()).customers,
    });
    revalidatePath("/reports/cashflow");
    revalidatePath("/books");
    return { ok: true, data: null };
  } catch (error) {
    return toActionError(error);
  }
}
