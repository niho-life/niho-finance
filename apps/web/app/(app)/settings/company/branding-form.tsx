"use client";
import { useId } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { FormField, Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors } from "@/lib/action-types";
import { BrandMark } from "@/components/app-shell/brand-mark";
import { saveBrandingAction } from "./branding-actions";

export function BrandingForm({
  initial,
}: {
  initial: { name: string; logo: string | null; color: string };
}) {
  const id = useId();
  const toast = useToast();
  const { onSubmit, pending, error } = useFormSubmit(saveBrandingAction, {
    reset: false,
    onSuccess: () => toast("表示を保存しました"),
  });
  return (
    <form
      className="mt-5 max-w-xl space-y-3 border-t border-border pt-5"
      onSubmit={(event) => {
        const button = event.nativeEvent.submitter;
        const reset = event.currentTarget.elements.namedItem("reset");
        if (reset instanceof HTMLInputElement)
          reset.value =
            button instanceof HTMLButtonElement && button.value === "reset" ? "yes" : "no";
        onSubmit(event);
      }}
    >
      <h2 className="font-bold">表示</h2>
      {formLevelErrors(error, (name) =>
        ["brandName", "brandLogo", "brandColor"].includes(name),
      ).map((message) => (
        <p key={message} role="alert" className="text-danger">
          {message}
        </p>
      ))}
      <input type="hidden" name="reset" defaultValue="no" />
      <FormField label="表示名" htmlFor={id} error={error?.fieldErrors.brandName}>
        <Input id={id} name="brandName" defaultValue={initial.name} />
      </FormField>
      <FormField label="ロゴ" htmlFor={id + "-logo"} error={error?.fieldErrors.brandLogo}>
        <div className="flex items-center gap-3">
          <BrandMark logo={initial.logo} />
          <Input
            id={id + "-logo"}
            type="file"
            name="brandLogo"
            accept="image/png,image/jpeg,image/webp"
          />
        </div>
      </FormField>
      <FormField label="主の色" htmlFor={id + "-color"} error={error?.fieldErrors.brandColor}>
        <input
          id={id + "-color"}
          type="color"
          name="brandColor"
          defaultValue={initial.color}
          className="h-10 w-14"
        />
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "保存中…" : "表示を保存"}
        </Button>
        <Button type="submit" value="reset" formNoValidate disabled={pending}>
          元に戻す
        </Button>
      </div>
    </form>
  );
}
