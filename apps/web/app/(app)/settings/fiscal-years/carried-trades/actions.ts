"use server";
import { requireBooks } from "@/lib/books-guard";
import { getPrismaClient, previewCarriedTrades, registerCarriedTrades } from "@niho-finance/db";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

const inputs = z.array(
  z.object({
    partnerName: z.string(),
    accountId: z.string(),
    direction: z.enum(["receivable", "payable"]).optional(),
    occurredOn: z.custom<`${number}-${number}-${number}`>((v) => typeof v === "string"),
    dueDate: z.custom<`${number}-${number}-${number}`>((v) => typeof v === "string"),
    amount: z.bigint(),
    title: z.string(),
    sourceNumber: z.string().nullish(),
  }),
);

export async function previewCarriedTradesAction(rows: unknown) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return attempt(() => previewCarriedTrades(getPrismaClient(), inputs.parse(rows)));
}

export async function registerCarriedTradesAction(rows: unknown, splitOpening: boolean) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => {
    const trades = await registerCarriedTrades(getPrismaClient(), inputs.parse(rows), {
      actor: await actor(),
      splitOpening: z.boolean().parse(splitOpening),
    });
    revalidatePath("/", "layout");
    return trades.length;
  });
}
