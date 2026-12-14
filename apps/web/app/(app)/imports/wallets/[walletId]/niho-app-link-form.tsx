"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { describedBy, FormField, Input, Select } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { SyncButton } from "../../_components/sync-button";
import { removeNihoAppLinkAction, saveNihoAppLinkAction } from "../../actions";

export function NihoAppLinkForm({
  walletId,
  walletName,
  method,
  status,
}: {
  walletId: string;
  walletName: string;
  method: string;
  status: string | null;
}) {
  const id = useId();
  const toast = useToast();
  const [spotId, setSpotId] = useState("");
  const [settlement, setSettlement] = useState(method);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div className="max-w-lg space-y-3">
      <p className="text-sm text-muted">
        {method === "cash" ? `現金 · ${status ?? "未接続"}` : (status ?? "未接続")}
      </p>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          startTransition(async () => {
            const result = await saveNihoAppLinkAction(
              walletId,
              spotId,
              method === "cash" ? undefined : settlement,
            );
            if (result.ok) {
              setSpotId("");
              toast("NIHO アプリに接続しました");
            } else setError(result.fieldErrors.spotId ?? result.error);
          });
        }}
      >
        {method !== "cash" ? (
          <FormField label="受取方法" htmlFor={`${id}-method`}>
            <Select
              id={`${id}-method`}
              value={settlement}
              onChange={(event) => setSettlement(event.target.value)}
              disabled={pending}
            >
              <option value="paypay">PayPay</option>
              <option value="spacemarket">スペースマーケット</option>
              <option value="instabase">インスタベース</option>
            </Select>
          </FormField>
        ) : null}
        <FormField label="拠点 ID" htmlFor={id} required error={error ?? undefined}>
          <Input
            id={id}
            value={spotId}
            autoComplete="off"
            maxLength={128}
            required
            disabled={pending}
            {...describedBy(id, { error: error ?? undefined })}
            onChange={(event) => setSpotId(event.target.value)}
          />
        </FormField>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={pending || !spotId.trim()}>
            {pending && !confirming ? "保存中…" : "接続を保存"}
          </Button>
          {status && (
            <>
              <SyncButton walletId={walletId} walletName={walletName} source="nihoApp" />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => {
                  setError(null);
                  setConfirming(true);
                }}
              >
                接続を外す
              </Button>
            </>
          )}
        </div>
      </form>
      <ConfirmDialog
        open={confirming}
        title="NIHO アプリとの接続を外しますか"
        confirmLabel="接続を外す"
        pending={pending}
        error={error}
        onCancel={() => {
          setConfirming(false);
          setError(null);
        }}
        onConfirm={() =>
          startTransition(async () => {
            const result = await removeNihoAppLinkAction(walletId);
            if (result.ok) {
              setConfirming(false);
              toast("NIHO アプリとの接続を外しました");
            } else setError(result.error);
          })
        }
      >
        この口座で NIHO アプリからの同期を停止します。
      </ConfirmDialog>
    </div>
  );
}
