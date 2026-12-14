"use client";

import Image from "next/image";
import { useId } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { describedBy, FormField, Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors } from "@/lib/action-types";
import { saveInvoiceSealAction } from "../actions";

export function InvoiceSealForm({ initial }: { initial?: string }) {
  const id = useId();
  const toast = useToast();
  const save = useFormSubmit(saveInvoiceSealAction, {
    onSuccess: () => toast("電子印鑑を登録しました"),
  });
  const remove = useFormSubmit(saveInvoiceSealAction, {
    onSuccess: () => toast("電子印鑑の登録を解除しました"),
  });
  const pending = save.pending || remove.pending;
  const fieldError = save.error?.fieldErrors.sealImage;
  const help =
    "見積書・請求書・納品書・領収書の発行者欄に表示します。PNG・256 KB 以下・縦横各 2048 px 以下。";

  return (
    <section className="mt-8 max-w-xl space-y-3" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="text-[15px] font-extrabold">
        電子印鑑
      </h2>
      {initial ? (
        <Image
          src={initial}
          width={72}
          height={72}
          unoptimized
          alt="登録済みの印影"
          className="size-[72px] rounded border border-border bg-white object-contain p-1"
        />
      ) : null}
      {formLevelErrors(save.error, (name) => name === "sealImage").map((message) => (
        <p key={message} role="alert" className="text-[13px] text-danger">
          {message}
        </p>
      ))}
      <form onSubmit={save.onSubmit} noValidate>
        <FormField label="印影画像" htmlFor={id} help={help} error={fieldError}>
          <Input
            id={id}
            type="file"
            name="sealImage"
            accept="image/png,.png"
            disabled={pending}
            {...describedBy(id, { help, error: fieldError })}
          />
        </FormField>
        <Button className="mt-3" type="submit" variant="primary" disabled={pending}>
          {save.pending ? "登録中…" : initial ? "画像を差し替える" : "電子印鑑を登録"}
        </Button>
      </form>
      {initial ? (
        <form onSubmit={remove.onSubmit}>
          {formLevelErrors(remove.error, () => false).map((message) => (
            <p key={message} role="alert" className="mb-2 text-[13px] text-danger">
              {message}
            </p>
          ))}
          <input type="hidden" name="intent" value="remove" />
          <Button type="submit" variant="ghost" disabled={pending}>
            {remove.pending ? "解除中…" : "登録を解除"}
          </Button>
        </form>
      ) : null}
    </section>
  );
}
