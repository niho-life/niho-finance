"use server";

import { requireBooks } from "@/lib/books-guard";
import { getPrismaClient, postStatementWithDocument } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function postEvidenceStatementAction(values: unknown): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  const result = await attempt(async () =>
    postStatementWithDocument(getPrismaClient(), values, { actor: await actor() }),
  );
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  return { ok: true, data: null };
}
