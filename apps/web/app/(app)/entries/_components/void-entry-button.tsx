"use client";

import { withdrawalCancellation } from "@/app/(app)/payables/_components/withdrawal-cancellation";
import { displayDate, type CalendarDate } from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { entryNo } from "@/lib/format";
import { cancelRecordedEvidenceAction } from "../../documents/actions";
import { voidEntryAction } from "../actions";

const REASON_REQUIRED = "理由を入力してください";

/**
 * 取消 (11 §5): a danger confirmation with the reason (required) and the date of the reversal —
 * the first open date when the entry's month is closed. The page stays and shows the band. With the
 * one document of the entry, the person may void both in one step (13 §4.2).
 */
export function VoidEntryButton({
  entryId,
  no,
  reversalDate,
  lockedThrough,
  evidenceId = null,
  withdrawalPayments,
}: {
  withdrawalPayments?: Parameters<typeof withdrawalCancellation>[0];
  entryId: string;
  no: number;
  reversalDate: CalendarDate;
  /** Set when the entry is on or before the close. */
  lockedThrough: CalendarDate | null;
  /** The entry's only evidence, when both can be cancelled together. */
  evidenceId?: string | null;
}) {
  const id = useId();
  const group = withdrawalCancellation(withdrawalPayments);
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [withEvidence, setWithEvidence] = useState(false);
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    // The reason is what the dialog asks first.
    if (open) document.getElementById(`${id}-reason`)?.focus();
  }, [open, id]);

  function close() {
    setOpen(false);
    setError(null);
  }

  function confirm() {
    if (reason.trim() === "") {
      setError({ ok: false, error: REASON_REQUIRED, fieldErrors: { reason: REASON_REQUIRED } });
      return;
    }
    startTransition(async () => {
      if (evidenceId && withEvidence) {
        const both = await cancelRecordedEvidenceAction({
          documentId: evidenceId,
          targetId: entryId,
          reason,
        });
        if (!both.ok) {
          setError(both);
          return;
        }
        close();
        toast(`${entryNo(no)} と証憑を取り消しました`);
        router.refresh();
        return;
      }
      const result = await voidEntryAction(entryId, { reason });
      if (!result.ok) {
        setError(result);
        return;
      }
      setOpen(false);
      setReason("");
      setError(null);
      // The date the reversal was really given (the close may have moved since the page opened).
      toast(
        `${entryNo(no)} を取り消しました（反対仕訳 ${entryNo(result.data.reversalNo)}・${displayDate(result.data.reversalDate)} 付）`,
      );
      router.refresh();
    });
  }

  const dialogError = formLevelErrors(error, (field) => field === "reason").join(" / ") || null;

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="text-danger! hover:text-danger!"
        onClick={() => setOpen(true)}
      >
        取消
      </Button>
      <ConfirmDialog
        open={open}
        title={`${entryNo(no)} を取り消します`}
        confirmLabel={group?.confirmLabel ?? "取消"}
        variant="danger"
        pending={pending}
        error={dialogError}
        onCancel={close}
        onConfirm={confirm}
      >
        {group ? (
          group.content
        ) : (
          <>
            <p>
              借方と貸方を入れ替えた反対仕訳を{" "}
              <span className="num font-bold">{displayDate(reversalDate)}</span> 付で登録し、
              {entryNo(no)} を取消済みにします。どちらも台帳に残ります。
            </p>
            {lockedThrough ? (
              <p className="mt-2 text-[13px] text-muted">
                {displayDate(lockedThrough)}{" "}
                までは締めているため、反対仕訳の日付は開いている最初の日付です。
              </p>
            ) : null}
          </>
        )}
        <div className="mt-3">
          <FormField
            label="理由"
            htmlFor={`${id}-reason`}
            required
            error={error?.fieldErrors.reason}
          >
            <Textarea
              id={`${id}-reason`}
              value={reason}
              maxLength={500}
              onChange={(event) => {
                setReason(event.currentTarget.value);
                if (error?.fieldErrors.reason) setError(null);
              }}
            />
          </FormField>
        </div>
        {evidenceId ? (
          <label className="mt-3 inline-flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={withEvidence}
              onChange={(event) => setWithEvidence(event.currentTarget.checked)}
            />
            この取引の証憑も無効にする
          </label>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
