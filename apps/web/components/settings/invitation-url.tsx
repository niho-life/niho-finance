"use client";

import { useSyncExternalStore } from "react";
import type { Entrance } from "@/lib/sign-in/config";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";

export function InvitationUrl({
  name,
  appUrl,
  entrance,
  onClose,
}: {
  name: string;
  appUrl: string;
  entrance: Entrance;
  onClose?: () => void;
}) {
  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => "",
  );
  const url = appUrl || origin;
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
    <div className="grid gap-3 text-sm">
      {onClose ? (
        <p className="font-bold break-words">{name}</p>
      ) : (
        <p className="font-bold">本人に渡す URL</p>
      )}
      <p className="break-all">{url}</p>
      {entrance === "iap" && <p>Google Cloud の IAP で、このメールのアクセスを許可してください</p>}
      {entrance === "access" && <p>Cloudflare Access の方針にも、このメールを追加してください</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {onClose && (
          <Button variant="secondary" onClick={onClose}>
            閉じる
          </Button>
        )}
        <Button variant="primary" disabled={!url} onClick={() => void copy()}>
          URL をコピー
        </Button>
      </div>
    </div>
  );
}
