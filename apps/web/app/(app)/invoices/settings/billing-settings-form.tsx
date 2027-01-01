"use client";

import type { BillingSettings } from "@niho-finance/db";
import { useFormSubmit } from "@/components/settings/inline";
import { FormError } from "@/components/settings/row-parts";
import { Button } from "@/components/ui/button";
import { BillingFields } from "./billing-fields";
import { useToast } from "@/components/ui/toast";
import { saveBillingSettingsAction } from "../actions";

export function BillingSettingsForm({ initial }: { initial: BillingSettings }) {
  const toast = useToast();
  const form = useFormSubmit(saveBillingSettingsAction, {
    reset: false,
    onSuccess: () => toast("請求の設定を保存しました"),
  });
  return (
    <form
      className="grid min-w-0 gap-3 rounded-card border border-border bg-surface p-4"
      onSubmit={form.onSubmit}
    >
      <BillingFields initial={initial} />
      <FormError error={form.error} />
      <Button type="submit" disabled={form.pending}>
        設定を保存
      </Button>
    </form>
  );
}
