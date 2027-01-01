"use server";

import { requireBooks } from "@/lib/books-guard";
import { getPrismaClient, saveSegmentAllocation, SettingsError } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { toActionError } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function saveSegmentAllocationAction(
  fiscalYearId: string,
  form: FormData,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  try {
    const entries = [];
    for (const [id, raw] of form) {
      if (!id.startsWith("weight:")) continue;
      if (typeof raw !== "string" || (raw !== "" && !/^\d{1,3}(?:\.\d{1,2})?$/.test(raw))) {
        throw new SettingsError("比率は小数第2位までの数で入力してください");
      }
      const [whole, fraction] = raw.split(".");
      const value = Number(whole || "0") * 100 + Number((fraction ?? "").padEnd(2, "0"));
      entries.push([id.slice(7), value] as const);
    }
    await saveSegmentAllocation(getPrismaClient(), fiscalYearId, Object.fromEntries(entries), {
      actor: await actor(),
    });
    revalidatePath("/settings/segments");
    revalidatePath("/reports/segments");
    revalidatePath("/books");
    return { ok: true, data: null };
  } catch (error) {
    return toActionError(error);
  }
}
