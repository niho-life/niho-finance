import { getPrismaClient } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";

export const prisma = () => getPrismaClient();
export const by = async () => ({ actor: await actor() });

export async function write<T, R>(
  run: () => Promise<T>,
  toData: (value: T) => R,
): Promise<ActionResult<R>> {
  const result = await attempt(run);
  if (!result.ok) return result;
  // The shell shows the company and the fiscal year, and the index shows counts: refresh all.
  revalidatePath("/", "layout");
  return { ok: true, data: toData(result.data) };
}

export const nothing = () => null;
