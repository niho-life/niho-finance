"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { expenseReportAction } from "./actions";

export function ReportControls({
  id,
  canApprove,
  canSubmit,
  canVoid,
  withdrawRevision,
}: {
  id: string;
  canApprove: boolean;
  canSubmit: boolean;
  canVoid: boolean;
  withdrawRevision?: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, setConfirm] = useState<"reject" | "void" | null>(null);

  function run(action: "withdraw" | "submit" | "approve" | "return" | "reject" | "void") {
    if (["return", "reject", "void"].includes(action) && !reason.trim()) {
      setError("理由を書いてください");
      document.getElementById(reasonId)?.focus();
      return;
    }
    startTransition(async () => {
      const result = await expenseReportAction(id, action, reason, withdrawRevision);
      if (!result.ok) setError(result.error);
      else {
        setError(null);
        setConfirm(null);
        setReason("");
        const messages = {
          approve: "承認しました",
          reject: "却下しました",
          return: "差し戻しました",
          submit: "申請しました",
          withdraw: "下書きに戻しました",
          void: "取り消しました",
        };
        toast(messages[action]);
        router.refresh();
      }
    });
  }
  function ask(action: "reject" | "void") {
    if (reason.trim()) setConfirm(action);
    else {
      setError("理由を書いてください");
      document.getElementById(reasonId)?.focus();
    }
  }
  if (!canApprove && !canSubmit && !canVoid && withdrawRevision === undefined) return null;
  return (
    <section className="space-y-2">
      {canApprove || canVoid ? (
        <label htmlFor={reasonId} className="block text-sm">
          {canApprove ? "コメント" : "取消理由"}
          <Textarea
            id={reasonId}
            rows={2}
            placeholder={canApprove ? "差し戻し・却下は必須" : undefined}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            aria-invalid={error === "理由を書いてください"}
          />
        </label>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canApprove ? (
          <>
            <Button size="sm" disabled={pending} onClick={() => ask("reject")}>
              却下する
            </Button>
            <Button size="sm" disabled={pending} onClick={() => run("return")}>
              差し戻す
            </Button>
            <Button
              size="sm"
              className="ml-auto"
              variant="primary"
              disabled={pending}
              onClick={() => run("approve")}
            >
              承認する
            </Button>
          </>
        ) : null}
        {canSubmit ? (
          <Button variant="primary" disabled={pending} onClick={() => run("submit")}>
            申請する
          </Button>
        ) : null}
        {withdrawRevision !== undefined ? (
          <Button size="sm" disabled={pending} onClick={() => run("withdraw")}>
            下書きに戻す
          </Button>
        ) : null}
        {canVoid ? (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => ask("void")}>
            取り消す
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirm !== null}
        title={confirm === "reject" ? "申請を却下しますか" : "申請を取り消しますか"}
        confirmLabel={confirm === "reject" ? "却下する" : "取り消す"}
        variant="danger"
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm) run(confirm);
        }}
        pending={pending}
        error={error}
      >
        <p>
          {confirm === "reject"
            ? "却下した申請は出し直せません。"
            : "支払待ちの申請では、取消の仕訳を登録します。"}
        </p>
      </ConfirmDialog>
    </section>
  );
}
