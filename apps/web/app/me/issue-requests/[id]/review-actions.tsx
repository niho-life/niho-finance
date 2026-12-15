"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { decideIssueRequestAction, submitIssueRequestAction } from "../actions";

export function IssueRequestButtons({
  id,
  submit,
  review,
}: {
  id: string;
  submit: boolean;
  review: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [mode, setMode] = useState<"submit" | "approve" | "return" | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const title =
    mode === "submit"
      ? "発行の承認を申請する"
      : mode === "approve"
        ? "承認して書類を発行する"
        : "下書きに差し戻す";

  function show(next: typeof mode) {
    setError(null);
    setReason("");
    setMode(next);
  }

  return (
    <div className="my-4 flex flex-wrap gap-2">
      {submit ? (
        <Button variant="primary" onClick={() => show("submit")}>
          承認を申請
        </Button>
      ) : null}
      {review ? (
        <>
          <Button variant="primary" onClick={() => show("approve")}>
            承認して発行
          </Button>
          <Button onClick={() => show("return")}>差し戻す</Button>
        </>
      ) : null}
      <ConfirmDialog
        open={mode !== null}
        title={title}
        confirmLabel={
          mode === "submit" ? "申請する" : mode === "approve" ? "承認して発行" : "差し戻す"
        }
        pending={pending}
        confirmDisabled={mode === "return" && !reason.trim()}
        error={error}
        onCancel={() => setMode(null)}
        onConfirm={() =>
          startTransition(async () => {
            if (mode === "submit") {
              const result = await submitIssueRequestAction(id);
              if (!result.ok) {
                setError(result.error);
                return;
              }
              toast(
                result.data.status === "approved"
                  ? "書類を発行しました"
                  : "発行の承認を申請しました",
              );
            } else if (mode) {
              const result = await decideIssueRequestAction(id, {
                approve: mode === "approve",
                reason,
              });
              if (!result.ok) {
                setError(Object.values(result.fieldErrors).flat().join(" / ") || result.error);
                return;
              }
              toast(
                result.data.status === "approved"
                  ? "承認して発行しました"
                  : (result.data.reason ?? "差し戻しました"),
              );
            }
            setMode(null);
            router.refresh();
          })
        }
      >
        {mode === "return" ? (
          <FormField label="理由" htmlFor="issue-return-reason" required>
            <Textarea
              id="issue-return-reason"
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
            />
          </FormField>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
