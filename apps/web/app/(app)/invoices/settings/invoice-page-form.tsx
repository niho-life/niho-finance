"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { saveInvoicePageAction } from "../actions";

export function InvoicePageForm({ enabled, canEdit }: { enabled: boolean; canEdit: boolean }) {
  const [checked, setChecked] = useState(enabled);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const toast = useToast();
  const router = useRouter();
  return (
    <section
      aria-labelledby="invoice-page"
      className="min-w-0 rounded-card border border-border bg-surface p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="invoice-page" className="font-bold">
          受取ページ
        </h2>
        <Switch
          label="受取ページ"
          checked={checked}
          disabled={!canEdit || pending}
          onCheckedChange={(value) => {
            setError("");
            setChecked(value);
          }}
        />
      </div>
      {error ? (
        <p role="alert" className="break-words text-sm text-danger">
          {error}
        </p>
      ) : null}
      {canEdit ? (
        <div className="mt-2 flex justify-end">
          <Button
            disabled={pending || checked === enabled}
            onClick={() =>
              startTransition(async () => {
                const result = await saveInvoicePageAction(checked);
                if (!result.ok) {
                  setError(result.error);
                  return;
                }
                setError("");
                toast("保存しました");
                router.refresh();
              })
            }
          >
            {pending ? "保存中…" : "保存"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
