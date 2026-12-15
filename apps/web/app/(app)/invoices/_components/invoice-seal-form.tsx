"use client";

import Image from "next/image";
import { useId } from "react";
import { useFormSubmit } from "@/components/settings/inline";
import { Button } from "@/components/ui/button";
import { describedBy, FormField, Input } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors } from "@/lib/action-types";
import { saveInvoiceLogoAction, saveInvoiceSealAction } from "../actions";

export function InvoiceSealForm({ initial, logo = false }: { initial?: string; logo?: boolean }) {
  const action = logo ? saveInvoiceLogoAction : saveInvoiceSealAction;
  const label = logo ? "ロゴ" : "電子印鑑";
  const id = useId();
  const toast = useToast();
  const save = useFormSubmit(action, {
    onSuccess: () => toast(`${label}を登録しました`),
  });
  const remove = useFormSubmit(action, {
    onSuccess: () => toast(`${label}の登録を解除しました`),
  });
  const pending = save.pending || remove.pending;
  const fieldError = save.error?.fieldErrors.sealImage;
  const help = "PNG · 256 KB・2048 px まで";

  return (
    <section className="mt-3 min-w-0 space-y-3" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="text-[15px] font-extrabold">
        {label}
      </h2>
      {initial ? (
        <Image
          src={initial}
          width={72}
          height={72}
          unoptimized
          alt={`登録済みの${label}`}
          className="size-[72px] rounded border border-border bg-white object-contain p-1"
        />
      ) : null}
      {formLevelErrors(save.error, (name) => name === "sealImage").map((message) => (
        <p key={message} role="alert" className="text-[13px] text-danger">
          {message}
        </p>
      ))}
      <form onSubmit={save.onSubmit} noValidate>
        <FormField
          label={logo ? "ロゴ画像" : "印影画像"}
          htmlFor={id}
          help={help}
          error={fieldError}
        >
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
          {save.pending ? "登録中…" : initial ? "画像を差し替える" : `${label}を登録`}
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
