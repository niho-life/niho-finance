import { getPrismaClient, checkInvoiceCardPayment, SettingsError } from "@niho-finance/db";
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
  // The list, the detail, the journal (売掛金 / 入金) and the home read what changed.
  revalidatePath("/", "layout");
  return { ok: true, data: toData(result.data) };
}

export type InvoiceActionResult<T> = ActionResult<T> & { refresh?: true; notice?: string };

export async function checkedInvoiceAction<T>(
  run: (
    check: (
      id: string | string[],
      options: { actor: string; walletTransactionId?: string | null },
    ) => Promise<void>,
  ) => Promise<T>,
): Promise<InvoiceActionResult<T>> {
  const feedback: { refresh?: true; notice?: string } = {};
  const result = await attempt(() =>
    run(async (id, options) => {
      const state = await checkInvoiceCardPayment(prisma(), id, options);
      if (state === "unknown") feedback.notice = "カードの入金は確かめられませんでした";
      if (state === "recorded" || state === "review") {
        feedback.refresh = true;
        revalidatePath("/", "layout");
        throw new SettingsError(
          state === "recorded"
            ? "カードで支払われています。入金を記録しました"
            : "カードで支払われています。要対応で確認してください",
        );
      }
    }),
  );
  if (result.ok && feedback.notice) return { ...result, notice: feedback.notice };
  if (feedback.refresh) return { ...result, refresh: true };
  return result;
}
