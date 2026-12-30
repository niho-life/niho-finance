"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { cancelImportBatchAction } from "../actions";

export function CancelImport({ id, count }: { id: string; count: number }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const toast = useToast();
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        取込を取り消す
      </Button>
      <ConfirmDialog
        open={open}
        title={`取込の取消・明細 ${count} 件`}
        variant="danger"
        confirmLabel="取込を取り消す"
        pending={pending}
        error={error}
        onCancel={() => setOpen(false)}
        onConfirm={() =>
          startTransition(async () => {
            const result = await cancelImportBatchAction(id, reason);
            if (result.ok) {
              setOpen(false);
              toast(`明細 ${result.data} 件の取込を取り消しました`);
            } else setError(result.error);
          })
        }
      >
        <label className="block">
          理由（任意）
          <textarea
            className="control w-full"
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
      </ConfirmDialog>
    </>
  );
}
