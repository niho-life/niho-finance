"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { FormField, Input } from "@/components/ui/form";
import { cancelDepositAction } from "../deposit-actions";

export function CancelDepositButton({
  statement,
  journalEntryId,
}: {
  statement: string;
  journalEntryId: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const toast = useToast();

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        この配分を取り消す
      </Button>
      <ConfirmDialog
        open={open}
        title="入金照合の取消"
        confirmLabel="取り消す"
        pending={pending}
        error={error}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onConfirm={() => {
          if (!reason.trim()) {
            setError("取消の理由を入力してください");
            return;
          }
          startTransition(async () => {
            const result = await cancelDepositAction(statement, { journalEntryId, reason });
            if (!result.ok) {
              setError(result.error);
              return;
            }
            setOpen(false);
            setReason("");
            router.refresh();
            toast("照合を取り消しました");
          });
        }}
      >
        <p className="mb-2">元の仕訳を残し、反対仕訳を登録して入金と明細の残額を戻します。</p>
        <FormField htmlFor={`deposit-reason-${journalEntryId}`} label="取消理由" required>
          <Input
            id={`deposit-reason-${journalEntryId}`}
            value={reason}
            maxLength={300}
            onChange={(event) => setReason(event.target.value)}
          />
        </FormField>
      </ConfirmDialog>
    </>
  );
}
