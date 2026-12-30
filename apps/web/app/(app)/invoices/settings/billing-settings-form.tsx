"use client";

import type { BillingSettings } from "@niho-finance/db";
import { INVOICE_ROUNDING_LABELS } from "@niho-finance/ledger";
import { useId } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { FormError } from "@/components/settings/row-parts";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { saveBillingSettingsAction } from "../actions";

export function BillingFields({
  initial,
  partner = false,
}: {
  initial: { [K in keyof BillingSettings]: BillingSettings[K] | null };
  partner?: boolean;
}) {
  const id = useId();
  return (
    <fieldset className="grid min-w-0 gap-3">
      <legend className="mb-2 text-sm font-bold">請求の支払条件</legend>
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3">
        {(
          [
            ["billingClosingDay", "締め日", 1, 31],
            ["billingDueMonths", "何か月後", 0, 3],
            ["billingDueDay", "支払日", 1, 31],
          ] as const
        ).map(([name, label, min, max]) => (
          <FormField key={name} label={label} htmlFor={id + name} className="min-w-0">
            <Input
              type="number"
              id={id + name}
              name={name}
              min={min}
              max={max}
              required={!partner}
              defaultValue={initial[name] ?? ""}
              placeholder={partner ? "会社の既定" : undefined}
            />
          </FormField>
        ))}
      </div>
      <span className="text-xs text-muted">31：末日</span>
      <FormField label="端数処理" htmlFor={id + "rounding"}>
        <Select
          id={id + "rounding"}
          name="invoiceRounding"
          defaultValue={initial.invoiceRounding ?? ""}
        >
          {partner ? <option value="">会社の既定</option> : null}
          {Object.entries(INVOICE_ROUNDING_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </FormField>
    </fieldset>
  );
}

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
