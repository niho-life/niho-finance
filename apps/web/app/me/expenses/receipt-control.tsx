"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { discardExpenseReceiptAction, withdrawCardReceiptAction } from "./actions";

export function ReceiptControl({ id, discard = false }: { id: string; discard?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [saving, start] = useTransition();
  return (
    <>
      <Button className="min-h-11" disabled={saving} onClick={() => setOpen(true)}>
        {discard ? "写真を消す" : "取り下げる"}
      </Button>
      <ConfirmDialog
        open={open}
        title={discard ? "写真を消しますか" : "提出を取り下げますか"}
        confirmLabel={discard ? "写真を消す" : "取り下げる"}
        variant="danger"
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          setOpen(false);
          start(async () => {
            const result = await (discard
              ? discardExpenseReceiptAction(id)
              : withdrawCardReceiptAction(id));
            if (!result.ok) setError(result.error);
            else router.refresh();
          });
        }}
      >
        {discard
          ? "写真と読み取った内容を消します。元に戻せません。紙の領収書がないときは、消さずに経理に渡してください。"
          : null}
      </ConfirmDialog>
      {error ? <p role="alert">{error}</p> : null}
    </>
  );
}
