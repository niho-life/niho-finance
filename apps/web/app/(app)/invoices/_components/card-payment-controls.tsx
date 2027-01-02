"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { recoverCardPaymentAction } from "../actions";

export function CardPaymentStatus({
  url,
  paid,
  active,
}: {
  url: string;
  paid: boolean;
  active: boolean;
}) {
  const toast = useToast();
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast("URL をコピーしました");
    } catch {
      toast("URL をコピーできませんでした", { tone: "error" });
    }
  }
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 text-sm">
      <span>支払いページ · {paid ? "お支払い済み" : active ? "受付中" : "停止"}</span>
      <Button className="min-h-11" variant="ghost" onClick={() => void copy()}>
        URL をコピー
      </Button>
    </div>
  );
}

export function CardPaymentRecovery({
  id,
  skip,
  bankFallback,
}: {
  id: string;
  skip?: boolean;
  bankFallback?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const [pending, startTransition] = useTransition();
  function recover() {
    startTransition(async () => {
      const result = await recoverCardPaymentAction(id, !!skip);
      if (!result.ok) toast(result.error, { tone: "error" });
      setConfirm(false);
      router.refresh();
    });
  }
  if (!skip)
    return (
      <Button className="min-h-11" variant="primary" disabled={pending} onClick={recover}>
        {pending ? "作成中…" : "もう一度作る"}
      </Button>
    );
  return (
    <>
      <Button
        className="min-h-11"
        variant="ghost"
        disabled={pending}
        onClick={() => setConfirm(true)}
      >
        カード決済を外す
      </Button>
      <ConfirmDialog
        open={confirm}
        title="カード決済を外す"
        confirmLabel="カード決済を外す"
        buttonClassName="min-h-11"
        pending={pending}
        onConfirm={recover}
        onCancel={() => setConfirm(false)}
      >
        {bankFallback
          ? "PDF にカードの案内が載らなくなり、代わりに振込先が載ります。"
          : "PDF にカードの案内が載らなくなります。"}
      </ConfirmDialog>
    </>
  );
}
