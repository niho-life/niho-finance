"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { discardDocumentAction } from "../actions";

/**
 * 取り消す (13 §4.2): a photo nothing uses yet, with what was read from it. Shown only while
 * `DocumentDetail.staged`. The document is gone afterwards: `nextHref` is where to go from its own
 * page, `onDiscarded` what else the caller does.
 */
export function DiscardDocumentButton({
  documentId,
  nextHref,
  onDiscarded,
}: {
  documentId: string;
  nextHref?: string;
  onDiscarded?: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function close() {
    setOpen(false);
    setError(null);
  }

  function confirm() {
    startTransition(async () => {
      const result = await discardDocumentAction(documentId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      close();
      toast("写真を消しました");
      onDiscarded?.();
      if (nextHref) router.push(nextHref);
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
        取り消す
      </Button>
      <ConfirmDialog
        open={open}
        title="証憑を取り消します"
        confirmLabel="写真を消す"
        variant="danger"
        pending={pending}
        error={error}
        onCancel={close}
        onConfirm={confirm}
      >
        <p>
          写真と読み取った内容を消します。元に戻せません。紙の原本がないときは消さずに、証憑の詳細の「無効にする」で残してください。
        </p>
      </ConfirmDialog>
    </>
  );
}
