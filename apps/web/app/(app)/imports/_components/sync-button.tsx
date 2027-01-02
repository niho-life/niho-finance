"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button, type ButtonSize, type ButtonVariant } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { importErrorMessage } from "../_lib/format";
import { syncNihoAppAction, syncStripeAction } from "../actions";
import { countsText } from "../_lib/format";

/**
 * 同期 of a connected Stripe wallet (12-imports §4.4): runs at once, tells the result in a toast
 * (新規・重複・失敗, or why it failed) and refreshes the page, whose history shows the batch.
 */
export function SyncButton({
  walletId,
  walletName,
  source = "stripe",
  variant = "secondary",
  size = "sm",
}: {
  walletId: string;
  walletName: string;
  source?: "stripe" | "nihoApp";
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  function sync() {
    startTransition(async () => {
      const syncAction = source === "nihoApp" ? syncNihoAppAction : syncStripeAction;
      const result = await syncAction(walletId);
      if (!result.ok) {
        toast(result.error, { tone: "error" });
      } else if (result.data.error) {
        toast(`${walletName} を同期できませんでした。${importErrorMessage(result.data.error)}`, {
          tone: "error",
        });
      } else {
        toast(
          `${walletName} を同期しました。${countsText(result.data)}${result.data.carriedMessage ?? ""}`,
        );
      }
      router.refresh();
    });
  }

  return (
    <Button
      variant={variant}
      size={size}
      onClick={sync}
      disabled={pending}
      aria-label={`${walletName} を同期`}
    >
      {pending ? "同期中…" : "同期"}
    </Button>
  );
}
