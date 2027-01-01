"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, type ButtonVariant } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { ensureDefaultWalletsAction } from "@/app/(app)/settings/shared-actions";

export function DefaultWalletsButton({
  variant = "primary",
  className,
  onCreated,
}: {
  variant?: ButtonVariant;
  className?: string;
  onCreated?: (wallets: { cashWalletId: string; ownerWalletId: string }) => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function create() {
    startTransition(async () => {
      const result = await ensureDefaultWalletsAction();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      onCreated?.(result.data);
      toast("現金と役員立替を用意しました");
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button variant={variant} className={className} disabled={pending} onClick={create}>
        {pending ? "作成中…" : "現金と役員立替を作る"}
      </Button>
      {error ? (
        <p role="alert" className="text-[12px] font-bold text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
