"use server";

import { requireBooks } from "@/lib/books-guard";
import {
  cancelManualOpenTrade,
  cancelCarriedTrade,
  cancelManualTradeSettlement,
  getPrismaClient,
  invoicePaymentSchema,
  postManualTradeSettlement,
  voidEntrySchema,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, parseId } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function recordTradeSettlement(id: string, values: unknown): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  const result = await attempt(async () => {
    const input = invoicePaymentSchema.omit({ walletTransactionId: true }).parse(values);
    return postManualTradeSettlement(
      getPrismaClient(),
      { ...input, tradeId: parseId(id) },
      { actor: await actor() },
    );
  });
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  return { ok: true, data: null };
}

export async function cancelManualTrade(
  kind: "trade" | "settlement" | "carried",
  id: string,
  reason: string,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  const result = await attempt(async () => {
    const input = voidEntrySchema.parse({ reason });
    const db = getPrismaClient();
    const options = { actor: await actor() };
    const target = parseId(id);
    if (kind === "trade") await cancelManualOpenTrade(db, target, input.reason, options);
    else if (kind === "carried") await cancelCarriedTrade(db, target, input.reason, options);
    else await cancelManualTradeSettlement(db, target, input.reason, options);
  });
  if (!result.ok) return result;
  revalidatePath("/", "layout");
  return { ok: true, data: null };
}
