"use client";

import { displayDate, type CalendarDate } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { cancelRecordedEvidenceAction } from "../actions";

const DEFAULT_REASON = "間違えて登録した";

/**
 * 取引と証憑を取り消す (13 §4.2): the void of the entry (or the 明細待ち) and of its only evidence in
 * one step. Both records stay. Shown only when `checkRecordedEvidence` finds the pair.
 */
export function CancelRecordedEvidenceButton({
  documentId,
  targetId,
  summary,
  reversalDate,
}: {
  documentId: string;
  /** The entry or the 明細待ち. */
  targetId: string;
  /** 「2026/11/05 · 摘要 · 1,650」 */
  summary: string;
  /** The date of the reversing entry; `null` for a 明細待ち. */
  reversalDate: CalendarDate | null;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(DEFAULT_REASON);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function close() {
    setOpen(false);
    setError(null);
  }

  function confirm() {
    startTransition(async () => {
      const result = await cancelRecordedEvidenceAction({ documentId, targetId, reason });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      close();
      toast("取引と証憑を取り消しました");
      router.refresh();
    });
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="text-danger! hover:text-danger!"
        onClick={() => setOpen(true)}
      >
        取引と証憑を取り消す
      </Button>
      <ConfirmDialog
        open={open}
        title="取引と証憑を取り消します"
        confirmLabel="取引と証憑を取り消す"
        variant="danger"
        pending={pending}
        confirmDisabled={reason.trim() === ""}
        error={error}
        onCancel={close}
        onConfirm={confirm}
      >
        <p className="font-bold wrap-anywhere">{summary}</p>
        <p className="mt-2">
          {reversalDate ? (
            <>
              反対仕訳を <span className="num font-bold">{displayDate(reversalDate)}</span>{" "}
              付で登録し、証憑を無効にします。
            </>
          ) : (
            "明細待ちを取り消し、証憑を無効にします。"
          )}
          どちらも記録に残ります。
        </p>
        <div className="mt-3">
          <FormField label="理由" htmlFor={`${id}-reason`} required>
            <Textarea
              id={`${id}-reason`}
              value={reason}
              maxLength={200}
              onChange={(event) => setReason(event.currentTarget.value)}
            />
          </FormField>
        </div>
      </ConfirmDialog>
    </>
  );
}
