"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/action-types";
import { useSettingsForm } from "@/components/settings/settings-form";

export function ExternalTaxForm({
  action,
  initial,
  defaultExempt,
}: {
  action: (form: FormData) => Promise<ActionResult>;
  defaultExempt?: boolean;
  initial?: "general" | "exempt";
}) {
  const [selected, select] = useState<string | undefined>(
    initial ?? (defaultExempt ? "exempt" : undefined),
  );
  const toast = useToast();
  const { props, pending, error, dirty } = useSettingsForm(action, {
    onSuccess: () => toast("消費税を保存しました"),
  });
  return (
    <form {...props} className="mt-4 grid gap-4">
      <fieldset className="grid gap-2" aria-label="消費税">
        {(["general", "exempt"] as const).map((value) => (
          <label
            key={value}
            className={`flex cursor-pointer items-start gap-3 rounded-[10px] border px-3.5 py-3 ${selected === value ? "border-primary bg-primary-soft" : "border-border bg-surface"}`}
          >
            <input
              type="radio"
              name="consumptionTax"
              value={value}
              checked={selected === value}
              onChange={() => select(value)}
              className="mt-1 accent-[var(--primary)]"
            />
            <span className="font-bold">{value === "general" ? "課税事業者" : "免税事業者"}</span>
          </label>
        ))}
        {error && (
          <p role="alert" className="text-[12px] font-bold text-danger">
            {error.error}
          </p>
        )}
      </fieldset>
      <Button
        className="justify-self-end"
        type="submit"
        variant={initial ? "secondary" : "primary"}
        disabled={pending || (!!initial && !dirty)}
      >
        {initial ? "保存" : "口座の設定へ進む"}
      </Button>
    </form>
  );
}
