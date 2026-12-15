"use client";

import type { FilingReceiptKey } from "@niho-finance/reports";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { uploadDocument } from "@/lib/documents/upload-client";
import { saveFilingWorkflowAction } from "./actions";

export function FilingStatusButton({
  yearId,
  input,
  checked,
  disabledReason,
  label,
}: {
  yearId: string;
  input: { kind: "task" | "preparation"; key: string } | { kind: "paid" };
  checked: boolean;
  disabledReason?: string;
  label?: string;
}) {
  const [pending, transition] = useTransition();
  const reasonId = useId();
  const router = useRouter();
  const toast = useToast();
  return (
    <div className="grid justify-items-end gap-1 text-right">
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={pending || Boolean(disabledReason)}
        aria-describedby={disabledReason ? reasonId : undefined}
        onClick={() => {
          transition(async () => {
            const result = await saveFilingWorkflowAction(yearId, { ...input, checked: !checked });
            if (!result.ok) toast(result.error, { tone: "error" });
            else router.refresh();
          });
        }}
      >
        {pending ? "保存中…" : checked ? "済みを戻す" : (label ?? "済みにする")}
      </Button>
      {disabledReason ? (
        <p id={reasonId} className="max-w-52 text-xs text-muted">
          {disabledReason}
        </p>
      ) : null}
    </div>
  );
}

export function FilingReceiptUpload({
  yearId,
  scope,
  disabled,
  saved,
}: {
  yearId: string;
  scope: FilingReceiptKey;
  disabled: boolean;
  saved: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [pending, transition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [stored, setStored] = useState<string | null>(null);
  const router = useRouter();
  const toast = useToast();

  async function register(documentId: string) {
    const result = await saveFilingWorkflowAction(yearId, {
      kind: "receipt",
      key: scope,
      documentId,
    });
    if (!result.ok) {
      setStored(documentId);
      setError(result.error);
      return;
    }
    setStored(null);
    setError(null);
    toast("受信通知を保存しました");
    router.refresh();
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <input
        type="file"
        accept="application/pdf,.pdf"
        hidden
        ref={ref}
        onChange={(event) => {
          const file = event.currentTarget.files?.item(0);
          event.currentTarget.value = "";
          if (!file) return;
          if (!file.name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") {
            setError("受信通知の PDF を選んでください");
            return;
          }
          transition(async () => {
            setError(null);
            const result = await uploadDocument(file, { source: "upload", kind: "other" });
            if (result.outcome === "error") setError(result.message);
            else await register(result.documentId);
          });
        }}
      />
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={pending || disabled}
        onClick={() => (stored ? transition(() => register(stored)) : ref.current?.click())}
      >
        {pending
          ? "保存中…"
          : stored
            ? "記録を再試行"
            : saved
              ? "受信通知を更新"
              : "受信通知を預ける"}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
