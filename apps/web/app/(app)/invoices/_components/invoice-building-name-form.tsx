"use client";

import { useId } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { describedBy, FormField, Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors } from "@/lib/action-types";
import { saveInvoiceBuildingNameAction } from "../actions";

export function InvoiceBuildingNameForm({ initial }: { initial: string | null }) {
  const id = useId();
  const toast = useToast();
  const { onSubmit, pending, error } = useFormSubmit(saveInvoiceBuildingNameAction, {
    reset: false,
    onSuccess: () => toast("施設・建物名を保存しました"),
  });
  const fieldError = error?.fieldErrors.buildingName;
  const alerts = formLevelErrors(error, (name) => name === "buildingName");
  const help = "見積書・請求書・納品書で住所の次の行に表示します";

  return (
    <form onSubmit={onSubmit} noValidate className="mt-5 max-w-xl space-y-3">
      {alerts.map((message) => (
        <p key={message} role="alert" className="text-[13px] text-danger">
          {message}
        </p>
      ))}
      <FormField label="施設・建物名" htmlFor={id} help={help} error={fieldError}>
        <Input
          id={id}
          name="buildingName"
          defaultValue={initial ?? ""}
          maxLength={100}
          {...describedBy(id, { help, error: fieldError })}
        />
      </FormField>
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? "保存中…" : "施設・建物名を保存"}
      </Button>
    </form>
  );
}
