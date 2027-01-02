"use client";

import { useSettingsForm } from "@/components/settings/settings-form";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { saveReplyToAction } from "../actions";

export function ReplyToForm({ initial }: { initial: string | null }) {
  const toast = useToast();
  const { props, pending, error, dirty } = useSettingsForm(saveReplyToAction, {
    onSuccess: () => toast("返信先を保存しました"),
  });
  return (
    <form {...props} className="space-y-3">
      <FormField
        label="返信先のメールアドレス"
        htmlFor="customerReplyTo"
        error={error?.fieldErrors.customerReplyTo ?? error?.error}
      >
        <Input
          id="customerReplyTo"
          name="customerReplyTo"
          type="email"
          maxLength={254}
          className="min-h-11"
          defaultValue={initial ?? ""}
        />
      </FormField>
      <div className="flex justify-end">
        <Button className="min-h-11" type="submit" disabled={pending || !dirty}>
          保存する
        </Button>
      </div>
    </form>
  );
}
