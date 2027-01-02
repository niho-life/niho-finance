"use server";

import { requireBooks } from "@/lib/books-guard";
import {
  getPrismaClient,
  HANDOVER_STEP_KEYS,
  skipHandoverStep,
  unskipHandoverStep,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

const stepKey = z.enum(HANDOVER_STEP_KEYS, {
  error: "この項目は見つかりません。画面を読み込み直してから、もう一度試してください",
});

/** 不要にする / 戻す (10 §3.2). */
export async function setHandoverSkippedAction(key: string, skipped: boolean) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  const payrollDenied = key === "handover-payroll" ? await authorizeAction("payroll") : null;
  if (payrollDenied) return payrollDenied;
  return attempt(async () => {
    const write = skipped ? skipHandoverStep : unskipHandoverStep;
    await write(getPrismaClient(), { key: stepKey.parse(key) }, { actor: await actor() });
    revalidatePath("/", "layout");
    return null;
  });
}
