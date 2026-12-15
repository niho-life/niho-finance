"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { markSalesSentAction, resolveReceiptMailAction } from "../../send/actions";

export function ReceiptDeliveryAction({ id, attemptKey }: { id: string; attemptKey?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState<"delivered" | "undelivered" | null>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const title = open === "undelivered" ? "未送付に戻す" : "送付済みにする";
  function confirm() {
    if (!open) return;
    start(async () => {
      const result = attemptKey
        ? await resolveReceiptMailAction({ id, key: attemptKey, delivered: open === "delivered" })
        : await markSalesSentAction([id], true);
      if (!result.ok || (result.data && result.data.failed > 0)) {
        setError(result.ok ? "送付の状態を読み込み直してください" : result.error);
        return;
      }
      setOpen(null);
      toast(open === "undelivered" ? "未送付に戻しました" : "送付済みにしました");
      router.refresh();
    });
  }
  return (
    <>
      <Button
        size="sm"
        onClick={() => {
          setError(null);
          setOpen("delivered");
        }}
      >
        送付済みにする
      </Button>
      {attemptKey ? (
        <Button
          size="sm"
          onClick={() => {
            setError(null);
            setOpen("undelivered");
          }}
        >
          未送付に戻す
        </Button>
      ) : null}
      <ConfirmDialog
        open={open !== null}
        title={title}
        confirmLabel={title}
        pending={pending}
        error={error}
        onCancel={() => setOpen(null)}
        onConfirm={confirm}
      >
        <p>
          {attemptKey
            ? open === "undelivered"
              ? "送られていないことを確認済み"
              : "届いていることを確認済み"
            : "郵送または手渡しを記録"}
        </p>
      </ConfirmDialog>
    </>
  );
}
