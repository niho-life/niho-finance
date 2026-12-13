"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { resetNihoAppWalletAction, saveNihoAppAccountingAction, syncNihoAppWalletAction } from "../../actions";

const paymentMethodLabels: Readonly<Record<string, string>> = {
  CASH: "現金",
  PAYPAY: "PayPay",
  STRIPE: "Stripe",
  BANK_TRANSFER: "銀行振込",
  CARD: "カード",
  OTHER: "その他",
};

export function NihoAppAccountingForm({
  walletId,
  methods,
  connected,
}: {
  walletId: string;
  methods: readonly string[];
  connected: string | null;
}) {
  const router = useRouter();
  const fieldId = useId();
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const spotId = values.get("spotId");
    const paymentMethod = values.get("paymentMethod");
    startTransition(async () => {
      const result = await saveNihoAppAccountingAction({
        walletId,
        spotId: typeof spotId === "string" ? spotId : "",
        paymentMethod: typeof paymentMethod === "string" ? paymentMethod : "",
      });
      setMessage(result.ok ? "会計連携を保存しました" : result.error);
      if (result.ok) router.refresh();
    });
  }

  function sync() {
    startTransition(async () => {
      const result = await syncNihoAppWalletAction(walletId);
      setMessage(result.ok ? result.data.message : result.error);
      if (result.ok) router.refresh();
    });
  }

  function reset() {
    startTransition(async () => {
      const result = await resetNihoAppWalletAction(walletId);
      if (!result.ok) {
        setResetError(result.error);
        return;
      }
      setConfirmReset(false);
      setMessage("同期位置を初期化しました。次回は現在の対象期間の先頭から読み込みます");
      router.refresh();
    });
  }

  return (
    <div className="grid max-w-xl gap-3">
      {connected ? (
        <>
          <p className="text-[14px]">連携済み · {paymentMethodLabels[connected] ?? connected}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={sync} disabled={pending}>
              {pending ? "同期中…" : "同期する"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmReset(true)} disabled={pending}>
              同期位置を初期化
            </Button>
          </div>
        </>
      ) : (
        <form className="grid gap-3" onSubmit={save}>
          <label htmlFor={fieldId} className="grid gap-1 text-[14px] font-bold">
            拠点の識別子
            <input
              id={fieldId}
              name="spotId"
              type="password"
              required
              autoComplete="off"
              className="min-w-0 rounded-lg border border-border bg-surface px-3 py-2"
            />
          </label>
          <label className="grid gap-1 text-[14px] font-bold">
            決済手段
            <select
              name="paymentMethod"
              className="rounded-lg border border-border bg-surface px-3 py-2"
            >
              {methods.map((method) => (
                <option key={method} value={method}>
                  {paymentMethodLabels[method]}
                </option>
              ))}
            </select>
          </label>
          <div>
            <Button size="sm" type="submit" disabled={pending}>
              {pending ? "保存中…" : "連携を保存"}
            </Button>
          </div>
        </form>
      )}
      {message ? (
        <p className="text-[14px]" role="status">
          {message}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirmReset}
        title="拠点の同期位置を初期化する"
        confirmLabel="初期化する"
        pending={pending}
        error={resetError}
        onConfirm={reset}
        onCancel={() => {
          setConfirmReset(false);
          setResetError(null);
        }}
      >
        NIHO アプリで対象拠点と開始日を確認してください。同じ拠点の連携口座は、次回の同期で対象期間の先頭から読み直します。保存済みの明細・仕訳・証憑は保持します。
      </ConfirmDialog>
    </div>
  );
}
