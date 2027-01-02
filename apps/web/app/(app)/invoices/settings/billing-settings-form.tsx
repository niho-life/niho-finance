"use client";

import type { BillingSettings } from "@niho-finance/db";
import { useSettingsForm } from "@/components/settings/settings-form";
import { FormError } from "@/components/settings/row-parts";
import { Button } from "@/components/ui/button";
import { BillingFields } from "./billing-fields";
import { useToast } from "@/components/ui/toast";
import { saveBillingSettingsAction } from "../actions";

export function BillingSettingsForm({ initial }: { initial: BillingSettings }) {
  const toast = useToast();
  const form = useSettingsForm(saveBillingSettingsAction, {
    onSuccess: () => toast("請求の設定を保存しました"),
  });
  return (
    <form
      className="grid min-w-0 gap-3 rounded-card border border-border bg-surface p-4"
      {...form.props}
    >
      <BillingFields initial={initial} />
      <FormError error={form.error} />
      <div>
        <Button type="submit" variant="secondary" disabled={form.pending || !form.dirty}>
          保存
        </Button>
      </div>
    </form>
  );
}
