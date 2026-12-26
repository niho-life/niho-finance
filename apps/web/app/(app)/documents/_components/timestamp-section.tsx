"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { recheckTimestampAction, requestTimestampAgainAction } from "../actions";

/** The timestamp as the server formats it. */
export interface TimestampSummary {
  status: string;
  tone: "ok" | "warn" | "muted";
  problem: string | null;
  /** Label and value: 付与日時, 確認日時, 有効期限, 事業者. */
  details: readonly (readonly [string, string])[];
  hasCertificate: boolean;
  canRequestAgain: boolean;
}

const TONES = { ok: "text-success", warn: "text-warn", muted: "text-text" } as const;

/** タイムスタンプ (13 §4.3): what came of the request, and what a person can do about it. */
export function TimestampSection({
  documentId,
  timestamp,
}: {
  documentId: string;
  timestamp: TimestampSummary;
}) {
  const router = useRouter();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function close() {
    setAsking(false);
    setError(null);
  }

  function requestAgain() {
    startTransition(async () => {
      const result = await requestTimestampAgainAction(documentId);
      router.refresh();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      close();
      toast("タイムスタンプを依頼しました");
    });
  }

  function recheck() {
    startTransition(async () => {
      const result = await recheckTimestampAction(documentId);
      router.refresh();
      toast(result.ok ? "タイムスタンプを確認しました" : result.error);
    });
  }

  return (
    <section aria-labelledby="document-timestamp">
      <h2 id="document-timestamp" className="mb-2 text-[15px] font-extrabold">
        タイムスタンプ
      </h2>
      <p className={`text-sm font-bold ${TONES[timestamp.tone]}`}>{timestamp.status}</p>
      {timestamp.problem ? (
        <p className="mt-1 text-[13px] text-muted">{timestamp.problem}</p>
      ) : null}
      {timestamp.details.length ? (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
          {timestamp.details.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted">{label}</dt>
              <dd className="wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {timestamp.hasCertificate ? (
          <>
            <a
              className="text-[13px] font-bold underline underline-offset-4"
              href={`/api/documents/${documentId}/timestamp`}
              target="_blank"
              rel="noreferrer"
            >
              証明書を開く
            </a>
            <Button variant="ghost" size="sm" disabled={pending} onClick={recheck}>
              もう一度確認する
            </Button>
          </>
        ) : null}
        {timestamp.canRequestAgain ? (
          <Button size="sm" disabled={pending} onClick={() => setAsking(true)}>
            もう一度依頼する
          </Button>
        ) : null}
      </div>
      <p className="mt-2 text-[13px] text-muted">紙の原本は引き続き保管してください。</p>
      <ConfirmDialog
        open={asking}
        title="タイムスタンプをもう一度依頼します"
        confirmLabel="もう一度依頼する"
        pending={pending}
        error={error}
        onCancel={close}
        onConfirm={requestAgain}
      >
        <p>写真をもう一度送ります。今月の枠を 1 件使います。</p>
      </ConfirmDialog>
    </section>
  );
}
